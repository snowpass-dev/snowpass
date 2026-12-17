/**
 * Watching for a user-initiated credential capture.
 *
 * `reauthenticate_instance` opens a capture page and then needs to know
 * whether the browser extension wrote a new capture. It answers that from the
 * bulk safe-metadata read alone — never a secret read, never a generation ID —
 * so the tool never reaches into the credential action path.
 *
 * A capture is recognised by, in order of strength:
 *   1. `lastCapturedAt` moving forward (companions that report it; this also
 *      catches an identical re-capture that kept the generation);
 *   2. the entry appearing, or a tombstone regaining credentials;
 *   3. verification evidence resetting to null, which only a new generation does.
 * Without `lastCapturedAt` (an older companion, or an entry stored before it
 * existed), 2 and 3 are all there is, and they miss an identical re-capture,
 * a new generation replacing one that was never verified, and a new generation
 * that a concurrent call verified before the next poll. Those report
 * `captured: false` rather than a guess.
 *
 * Whether the credentials themselves changed is reported separately: an
 * identical re-capture (same browser session) is a capture, but it cannot fix
 * a session the instance already refuses.
 */
import { listStoredInstances } from "./credentialStoreClient.js";
import type {
	CredentialStoreOptions,
	CredentialVerification,
	StoredInstanceSummary
} from "./credentialStoreClient.js";
import { AUTH_POLL_INTERVAL_MS, isFatalPollError } from "./instanceCredentials.js";

/**
 * How long the re-authentication tools wait. Kept well under the 60-second
 * request timeout many MCP clients apply to a tool call, so the tool's own
 * "nothing arrived" answer reaches the model instead of a client timeout.
 */
export const RECAPTURE_WAIT_MS = 45 * 1000;

/** Each localhost metadata read is short; a wedged server must not stall the wait. */
const READ_TIMEOUT_MS = 5000;

/** One entry to watch: an instance origin. */
export interface RecaptureTarget {
	instanceUrl: string;
}

/** The part of a bulk item capture detection reads. */
export type CaptureSnapshot = Pick<
	StoredInstanceSummary,
	"instanceUrl" | "credentialPresent" | "lastVerification" | "lastCapturedAt"
>;

export interface RecaptureOutcome {
	target: RecaptureTarget;
	/** True once a new capture was seen for this target. */
	captured: boolean;
	/**
	 * For a capture: true when it stored different credentials (a new
	 * generation), false when it re-captured the same ones, null when the
	 * metadata cannot tell. Always null when nothing was captured.
	 */
	credentialsChanged: boolean | null;
	/** The entry as last read (null when it is still absent from the store). */
	entry: CaptureSnapshot | null;
}

export interface AwaitRecaptureOptions extends CredentialStoreOptions {
	pollIntervalMs?: number;
	/** Total wait; defaults to RECAPTURE_WAIT_MS. */
	waitTimeoutMs?: number;
}

/** The bulk item for `target`, or null when the store holds none. */
export function findCaptureSnapshot(
	status: StoredInstanceSummary[],
	target: RecaptureTarget
): CaptureSnapshot | null {
	return status.find((entry) => entry.instanceUrl === target.instanceUrl) ?? null;
}

/** Whether `after` shows a capture that `before` did not have. Pure. */
export function captureObserved(
	before: CaptureSnapshot | null,
	after: CaptureSnapshot | null
): boolean {
	if (!after || !after.credentialPresent) return false;
	if (after.lastCapturedAt !== null) {
		// Canonical ISO timestamps compare correctly as strings.
		return before?.lastCapturedAt == null || after.lastCapturedAt > before.lastCapturedAt;
	}
	if (!before || !before.credentialPresent) return true;
	if (before.instanceUrl !== after.instanceUrl) return true;
	return before.lastVerification !== null && after.lastVerification === null;
}

function sameVerification(a: CredentialVerification, b: CredentialVerification): boolean {
	return a.result === b.result && a.observedAt === b.observedAt && a.statusCode === b.statusCode;
}

/**
 * For an observed capture, whether it changed the credentials. Pure.
 *
 * A new generation always resets evidence to null, and a same-generation
 * re-capture keeps it, so kept evidence means unchanged. Evidence that was
 * already null, or that changed to other evidence, cannot be told apart.
 */
export function credentialsChanged(
	before: CaptureSnapshot | null,
	after: CaptureSnapshot
): boolean | null {
	if (!before || !before.credentialPresent) return true;
	if (before.instanceUrl !== after.instanceUrl) return true;
	if (before.lastVerification === null) return null;
	if (after.lastVerification === null) return true;
	return sameVerification(before.lastVerification, after.lastVerification) ? false : null;
}

/**
 * Poll the bulk metadata until every target shows a capture relative to
 * `before`, or the wait runs out; the last sleep is cut short so the wait ends
 * on time. A failed poll is retried on the next tick — the tab the user is
 * logging in through can outlive a companion hiccup — but when every poll
 * failed, the last error is thrown so the caller does not report "nothing
 * captured" for a store it could never read.
 */
export async function awaitRecapture(
	targets: RecaptureTarget[],
	before: StoredInstanceSummary[],
	options: AwaitRecaptureOptions = {}
): Promise<RecaptureOutcome[]> {
	const pollIntervalMs = options.pollIntervalMs ?? AUTH_POLL_INTERVAL_MS;
	const deadline = Date.now() + (options.waitTimeoutMs ?? RECAPTURE_WAIT_MS);
	const readOptions: CredentialStoreOptions = {
		port: options.port,
		timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS
	};

	const outcomes: RecaptureOutcome[] = targets.map((target) => ({
		target,
		captured: false,
		credentialsChanged: null,
		entry: findCaptureSnapshot(before, target)
	}));
	let readOnce = false;
	let lastError: unknown = null;

	while (Date.now() < deadline && outcomes.some((outcome) => !outcome.captured)) {
		const sleepMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
		await new Promise<void>((resolve) => setTimeout(resolve, sleepMs));
		let status: StoredInstanceSummary[];
		try {
			status = await listStoredInstances(readOptions);
		} catch (error) {
			if (isFatalPollError(error)) throw error;
			lastError = error;
			continue;
		}
		readOnce = true;
		for (const outcome of outcomes) {
			if (outcome.captured) continue;
			const previous = findCaptureSnapshot(before, outcome.target);
			const after = findCaptureSnapshot(status, outcome.target);
			outcome.entry = after;
			if (after && captureObserved(previous, after)) {
				outcome.captured = true;
				outcome.credentialsChanged = credentialsChanged(previous, after);
			}
		}
	}

	if (!readOnce && lastError) throw lastError;
	return outcomes;
}
