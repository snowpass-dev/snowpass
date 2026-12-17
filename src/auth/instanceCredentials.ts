/**
 * The single instance-credentials service: every credential read in this
 * server goes through here.
 *
 * The schema-v3 HTTP wire contract is implemented by credentialStoreClient.ts.
 * This module owns the short-lived action cache and the browser-auth polling
 * flow; it never reads or writes the companion's credential store directly.
 *
 * Credentials are keyed by instance origin and captured by the ServiceNow MCP
 * Connector browser extension, either from its "Connect to servicenow-mcp"
 * button or from the instance's capture page (`CAPTURE_PATH`).
 *
 * Read modes:
 *   - `listStoredInstances` / `peekStoredInstanceStatus`: schema-v3 bulk safe
 *     metadata. They make exactly one strict metadata request (the named-origin
 *     peek filters that same bulk result in memory) and NEVER open a browser.
 *   - `peekInstanceCredentials`: named-origin peek that reads the secrets an
 *     action needs. It NEVER opens a browser.
 *   - `resolveInstanceContext`: action path. Falls back to opening the
 *     instance's capture page in a browser and polling when no entry exists.
 *     A rejected tombstone is not treated as a missing entry.
 *   - `reauthenticateRejectedInstance`: 401 recovery path. Recovers a rejected
 *     generation, which is recoverable evidence rather than a missing origin.
 */
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { CAPTURE_PATH } from "./capturePath.js";
import { registerCaptureIntent } from "./companionClient.js";
import { companionEndpoint } from "./companionTransport.js";
import { openInBrowser } from "./openBrowser.js";
import {
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	listStoredInstances as listStoredInstancesFromStore,
	normalizeOrigin,
	readInstanceSecret,
	recordCredentialVerification,
	type CredentialStoreOptions,
	type SecretCredentialEntry,
	type SecretEntryState,
	type StoredInstanceSummary
} from "./credentialStoreClient.js";

export type {
	CredentialStoreOptions,
	CredentialVerification,
	CredentialVerificationUpdate,
	SecretCredentialEntry,
	SecretEntryState,
	StoredInstanceSummary
} from "./credentialStoreClient.js";
export {
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	CredentialStoreUnavailableError,
	CredentialStoreUnsupportedError,
	readInstanceSecret,
	recordCredentialVerification
} from "./credentialStoreClient.js";
export { CAPTURE_PATH } from "./capturePath.js";

/**
 * Secret/generation entry returned by the named-instance read. The generation
 * ID is deliberately kept in this internal model and never copied into the
 * public list status model.
 */
export type InstanceEntry = SecretCredentialEntry;

/** Where a credential entry was read from on the local credential server. */
export type CredentialSource = "per-instance" | "none";

/** Peek-only result of reading the credential store for one instance. */
export interface InstancePeek {
	/** Normalized instance origin the peek was performed against. */
	instanceUrl: string;
	/** The stored entry, or null when nothing is stored for this instance. */
	entry: InstanceEntry | null;
	/** Distinguishes a missing origin from a rejected, secret-less tombstone. */
	state: SecretEntryState;
	/** Which path answered: unified per-instance path, or neither. */
	source: CredentialSource;
}

export type PeekOptions = CredentialStoreOptions;

/**
 * The per-request context an action runs with. `credentialOrigin` is internal
 * metadata used to report action evidence for the store entry that supplied the
 * credentials; the startup AuthService fallback carries none.
 */
export interface InstanceContext {
	baseUrl: string;
	authHeaders: Record<string, string>;
	/** The origin whose store entry supplied the credentials. */
	credentialOrigin?: string;
	generationId?: string;
	/**
	 * Set only by the 401 re-authentication when its own browser login just
	 * captured this generation. A refusal of such credentials cannot be
	 * staleness, which is how the terminal error tells the two apart.
	 */
	capturedByBrowser?: true;
}

/**
 * How long a companion-sourced credential is reused without re-reading the
 * store. Short, so a `companion forget`/`reset` or a new capture made by
 * another process reaches a running MCP within a minute; a localhost read
 * costs far less than the ServiceNow request it precedes.
 */
export const CACHE_TTL_MS = 60 * 1000;
/** Every action-path request to the local companion gives up after this long. */
export const COMPANION_REQUEST_TIMEOUT_MS = 5000;
/** Accepted evidence for one generation is reported at most this often. */
export const ACCEPTED_EVIDENCE_INTERVAL_MS = 5 * 60 * 1000;
export const AUTH_POLL_INTERVAL_MS = 2000;
/** Long enough for an SSO + MFA login in the opened tab. */
export const AUTH_TIMEOUT_MS = 180 * 1000;

// Only positive (non-null) entries are stored. A missing key means "never
// fetched or expired". Browser auth flows populate this on success.
const cache: Map<string, { entry: InstanceEntry; at: number }> = new Map();

// Tracks in-progress browser auth flows so concurrent calls join instead of
// opening duplicate browser tabs. Flows are keyed by origin.
const pendingAuthFlows: Map<string, Promise<unknown>> = new Map();

// When accepted evidence was last sent, per origin + generation, and the
// reports still in flight (so tests and shutdown can wait for them).
const acceptedEvidence: Map<string, number> = new Map();
const evidenceInFlight: Set<Promise<void>> = new Set();

/** Join the in-progress flow for `key`, or start one with `start`. */
function joinOrStartAuthFlow<T>(key: string, start: () => Promise<T>): Promise<T> {
	const existing = pendingAuthFlows.get(key);
	if (existing) {
		logger.info("Joining in-progress browser auth flow", { flow: key });
		return existing as Promise<T>;
	}
	const flow = (async () => {
		try {
			return await start();
		} finally {
			pendingAuthFlows.delete(key);
		}
	})();
	pendingAuthFlows.set(key, flow);
	return flow;
}

/** Where the companion is expected, for messages (never contains a secret). */
function companionLocation(): string {
	return companionEndpoint().baseUrl;
}

function normalizeInstanceUrl(instanceUrl: string): string {
	return normalizeOrigin(instanceUrl);
}

/** Normalize a URL to its origin; null when it isn't a usable URL at all. */
export function originOf(url: string | undefined | null): string | null {
	if (!url) return null;
	try {
		return normalizeOrigin(url);
	} catch {
		return null;
	}
}

/**
 * Clear the in-memory credentials cache. Used by tests or when a fresh fetch
 * is required (e.g. after an authentication failure).
 */
export function clearInstanceCredentialsCache(): void {
	cache.clear();
	acceptedEvidence.clear();
}

/**
 * Drop the cached entry for a single instance (in-memory only). Use this
 * when you suspect creds are stale and want the next resolveInstanceContext
 * to re-fetch from the local server — useful after a 401 to give a manual
 * MCP-button sync a chance to be picked up before falling back to browser auth.
 */
export function clearCachedInstanceCredentials(instanceUrl: string): void {
	try {
		cache.delete(normalizeInstanceUrl(instanceUrl));
	} catch {
		// invalid URL — nothing to clear
	}
}

interface StoreRead {
	entry: InstanceEntry | null;
	source: CredentialSource;
	state: SecretEntryState;
}

/**
 * The one read: unified per-instance path only. The transport client owns
 * schema validation and returns a typed missing/tombstone/present outcome.
 */
async function readFromStore(
	normalizedUrl: string,
	port?: number,
	timeoutMs: number = COMPANION_REQUEST_TIMEOUT_MS
): Promise<StoreRead> {
	const result = await readInstanceSecret(normalizedUrl, { port, timeoutMs });
	return {
		entry: result.entry,
		source: result.state === "missing" ? "none" : "per-instance",
		state: result.state
	};
}

/**
 * Peek-only schema-v3 status for ONE named origin.
 *
 * Makes exactly one bulk metadata request and filters it in memory — never a
 * per-instance read, never a browser flow, never a ServiceNow request. The
 * returned report carries safe metadata only: credential presence plus the
 * latest historical verification evidence. It never contains a secret or a
 * generation ID.
 *
 * Returns null when the origin is not in the store at all. A rejection
 * tombstone is NOT that case: it is a stored entry with `credentialPresent:
 * false` and rejected evidence, so the caller can tell "never authenticated"
 * apart from "the instance refused these credentials".
 *
 * Throws when the local store is unavailable, unsupported, or malformed: an
 * unreadable store is an explicit failure, never fabricated status.
 */
export async function peekStoredInstanceStatus(
	instanceUrl: string,
	options: PeekOptions = {}
): Promise<StoredInstanceSummary | null> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	const stored = await listStoredInstancesFromStore(options);
	return stored.find((instance) => instance.instanceUrl === normalized) ?? null;
}

/**
 * Peek-only credential lookup: reads the store's per-instance path and
 * returns what it found.
 *
 * NEVER opens a browser, NEVER polls, NEVER writes the in-memory cache.
 * Status and discovery tooling must use this (or peekStoredInstanceStatus);
 * only action tools may trigger the browser flow via resolveInstanceContext.
 */
export async function peekInstanceCredentials(
	instanceUrl: string,
	options: PeekOptions = {}
): Promise<InstancePeek> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	const { entry, source, state } = await readFromStore(
		normalized,
		options.port,
		options.timeoutMs
	);
	return { instanceUrl: normalized, entry, source, state };
}

/**
 * Enumerate every instance in the schema-v3 credential store (peek-only).
 * The transport implementation lives in credentialStoreClient.ts; this
 * compatibility wrapper keeps the auth module's historical export surface.
 */
export async function listStoredInstances(
	options: PeekOptions = {}
): Promise<StoredInstanceSummary[]> {
	return listStoredInstancesFromStore(options);
}

/**
 * The browser entry point for a capture page on `origin`.
 *
 * Route through /login.do?sysparm_url=... rather than hitting the capture page
 * directly. /login.do is a public entry point that stores sysparm_url in the
 * server-side session before bouncing to the IdP, so the post-SSO redirect
 * target survives the SAML round-trip even when RelayState is dropped by the
 * platform's default-landing-page logic.
 */
export function loginRedirectUrl(origin: string, capturePath: string = CAPTURE_PATH): string {
	return `${origin}/login.do?sysparm_url=${encodeURIComponent(capturePath)}`;
}

/**
 * Open the capture page (SNC_BROWSER picks the browser). Throws synchronously
 * (so the auth flow fails) for a URL that is not a plain instance URL; a
 * browser that fails to start is logged and the poll still runs, so a manual
 * capture can complete the flow.
 */
function openBrowserForAuth(instanceUrl: string): void {
	const authUrl = loginRedirectUrl(instanceUrl, CAPTURE_PATH);
	// openInBrowser validates the URL synchronously; only the start is awaited lazily.
	const opening = openInBrowser(authUrl);
	Promise.resolve(opening).catch((err: Error) => {
		logger.warn("Failed to open browser for instance auth", {
			authUrl,
			error: err.message
		});
	});
}

/**
 * Errors a later poll cannot fix: the port is held by something that is not
 * this user's companion, or the companion answered for another origin.
 * Everything else (a restart, a token swap, a timeout, a 5xx) is retried.
 */
const FATAL_POLL_ERRORS = new Set(["companion_untrusted", "credential_isolation_violation"]);

export function isFatalPollError(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && FATAL_POLL_ERRORS.has(code);
}

/**
 * Poll until the capture arrives or AUTH_TIMEOUT_MS runs out. A failed read is
 * retried on the next tick (the user may be mid-SSO while the companion
 * restarts); if no read succeeded at all, the last error is thrown instead of
 * the timeout message.
 */
async function pollForCredentials(normalizedUrl: string): Promise<InstanceEntry> {
	const deadline = Date.now() + AUTH_TIMEOUT_MS;
	let readOnce = false;
	let lastError: unknown = null;
	while (Date.now() < deadline) {
		const sleepMs = Math.min(AUTH_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now()));
		await new Promise<void>((resolve) => setTimeout(resolve, sleepMs));
		let read: StoreRead;
		try {
			read = await readFromStore(
				normalizedUrl,
				undefined,
				Math.min(COMPANION_REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now()))
			);
		} catch (error) {
			if (isFatalPollError(error)) throw error;
			// One line per distinct failure, not one every poll.
			if (getErrorMessage(error) !== getErrorMessage(lastError)) {
				logger.warn("Credential poll failed; retrying until the login deadline", {
					instanceUrl: normalizedUrl,
					error: getErrorMessage(error)
				});
			}
			lastError = error;
			continue;
		}
		readOnce = true;
		if (read.state === "present" && read.entry) {
			cache.set(normalizedUrl, { entry: read.entry, at: Date.now() });
			return read.entry;
		}
	}
	if (!readOnce && lastError) throw lastError;
	throw new Error(
		`Authentication timed out for "${normalizedUrl}" after ${AUTH_TIMEOUT_MS / 1000}s. ` +
			`Please complete login in the browser tab that was opened, then retry. ` +
			`If nothing was captured, open the MCP Connector for ServiceNow extension popup: it must show ` +
			`"Paired" (pair it with "servicenow-mcp companion pair" or the pair_browser_extension tool) and, ` +
			`for a custom domain, "Allow access" for ${normalizedUrl}. Then use "Connect this tab" on the ` +
			`instance, or visit ${normalizedUrl}${CAPTURE_PATH} manually ` +
			`(companion at ${companionLocation()}; set SNC_BROWSER to the browser the extension is installed in).`
	);
}

/**
 * Opens a browser tab to the instance's capture page (CAPTURE_PATH) and polls
 * until credentials appear in the local server (or timeout).
 * Concurrent calls for the same URL join the same pending flow.
 */
function triggerBrowserAuth(normalizedUrl: string): Promise<InstanceEntry> {
	return joinOrStartAuthFlow(normalizedUrl, async () => {
		logger.info("No credentials found — opening browser for instance auth", {
			instanceUrl: normalizedUrl,
			authUrl: loginRedirectUrl(normalizedUrl, CAPTURE_PATH)
		});
		// Lets the extension capture this origin without asking (never throws).
		await registerCaptureIntent(normalizedUrl, { timeoutMs: COMPANION_REQUEST_TIMEOUT_MS });
		openBrowserForAuth(normalizedUrl);
		return pollForCredentials(normalizedUrl);
	});
}

/**
 * Resolve auth headers and base URL for an instance keyed by its origin URL.
 * Reads through the single credential path. When credentials are
 * missing, automatically opens the instance's capture page in the browser so
 * the browser extension captures the session, then polls until it appears.
 */
export async function resolveInstanceContext(instanceUrl: string): Promise<InstanceContext> {
	const normalized = normalizeInstanceUrl(instanceUrl);

	// Positive cache hit
	const cached = cache.get(normalized);
	if (cached && Date.now() - cached.at <= CACHE_TTL_MS) {
		return buildContext(normalized, cached.entry);
	}

	// Cache miss or stale — unified per-instance read.
	let read: StoreRead;
	try {
		read = await readFromStore(normalized);
	} catch (error) {
		logger.error("Failed to fetch instance credentials", {
			instanceUrl: normalized,
			error: getErrorMessage(error)
		});
		throw error;
	}

	const entry = read.entry;
	if (read.state === "present" && entry) {
		cache.set(normalized, { entry, at: Date.now() });
		return buildContext(normalized, entry);
	}
	if (read.state === "tombstone" && entry) {
		cache.delete(normalized);
		// A tombstone is deliberately not treated as a missing origin. Opening
		// another browser flow here would hide the last observed rejection and
		// make the action orchestrator unable to distinguish the two states.
		return buildContext(normalized, entry);
	}

	// Nothing stored anywhere — open browser tab and poll.
	const browserEntry = await triggerBrowserAuth(normalized);
	return buildContext(normalized, browserEntry);
}

/**
 * Recover a named-instance action after its credential generation was
 * rejected. Only the 401 recovery path in withAuthRetry calls this — status and
 * discovery tooling stays peek-only.
 *
 * A rejection tombstone is recoverable evidence, not a missing origin: the store
 * has already recorded why the generation failed, so what is missing is fresh
 * credentials, not the reason they were refused. When the store already holds a
 * *different* generation — a manual "Connect to servicenow-mcp" sync can land
 * while we are recovering — that generation is used directly. Otherwise the
 * existing browser-auth flow runs, and its origin-keyed write is the only way
 * new credentials enter the store, so recovery never bypasses the v3 contract.
 * Concurrent recoveries for one origin join the same pending flow.
 */
export async function reauthenticateRejectedInstance(
	instanceUrl: string,
	rejectedGenerationId: string
): Promise<InstanceContext> {
	const normalized = normalizeInstanceUrl(instanceUrl);

	// Whatever is cached is the generation the instance just refused.
	cache.delete(normalized);

	const read = await readFromStore(normalized);
	if (
		read.state === "present" &&
		read.entry &&
		read.entry.generationId !== rejectedGenerationId
	) {
		cache.set(normalized, { entry: read.entry, at: Date.now() });
		return buildContext(normalized, read.entry);
	}

	// Rejected, still missing, or superseded by another rejection: the one
	// bounded browser re-authentication, then the generation it captured.
	const entry = await triggerBrowserAuth(normalized);
	return { ...buildContext(normalized, entry), capturedByBrowser: true };
}

/**
 * Non-interactive re-read of one origin for the first step of 401 recovery:
 * drops the cached entry, reads the store once, and returns a context only when
 * the origin holds usable credentials. Never opens a browser — the recovery's
 * single browser flow is reauthenticateRejectedInstance's.
 */
export async function refreshInstanceContext(instanceUrl: string): Promise<InstanceContext | null> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	cache.delete(normalized);
	const read = await readFromStore(normalized);
	if (read.state !== "present" || !read.entry) return null;
	cache.set(normalized, { entry: read.entry, at: Date.now() });
	return buildContext(normalized, read.entry);
}

/** Forget one generation's cached secrets and evidence memo (it is gone or superseded). */
function invalidateGeneration(origin: string, generationId: string): void {
	const cached = cache.get(origin);
	if (!cached || cached.entry.generationId === generationId) cache.delete(origin);
	acceptedEvidence.delete(`${origin}\n${generationId}`);
}

/**
 * Record that `generationId` of `origin` just worked, without making the
 * caller wait. Sent at most once per generation per
 * ACCEPTED_EVIDENCE_INTERVAL_MS, and never concurrently for one generation:
 * every successful request would otherwise cost a companion round trip and
 * an fsync'd store rewrite. Best effort: failures are logged and allow the
 * next success to try again. A `not_found` (the origin was forgotten) or
 * `stale_generation` (a newer capture or a tombstone replaced it) answer
 * drops the cached secrets, so the next call re-reads the store.
 *
 * Returns the report's promise (never rejects) for callers that want to wait.
 */
export function reportAcceptedEvidence(
	origin: string,
	generationId: string,
	statusCode: number
): Promise<void> {
	const key = `${origin}\n${generationId}`;
	const now = Date.now();
	const last = acceptedEvidence.get(key);
	if (last !== undefined && now - last < ACCEPTED_EVIDENCE_INTERVAL_MS) return Promise.resolve();
	acceptedEvidence.set(key, now);
	if (acceptedEvidence.size > 256) {
		for (const [k, at] of acceptedEvidence) {
			if (now - at >= ACCEPTED_EVIDENCE_INTERVAL_MS) acceptedEvidence.delete(k);
		}
	}
	const report: Promise<void> = (async () => {
		try {
			const result = await recordCredentialVerification(origin, generationId, statusCode, {
				timeoutMs: COMPANION_REQUEST_TIMEOUT_MS
			});
			if (result.kind === "stale_generation") {
				logger.info("Stored credentials changed since this generation was read", {
					instanceUrl: origin
				});
				invalidateGeneration(origin, generationId);
			}
		} catch (error) {
			if (acceptedEvidence.get(key) === now) acceptedEvidence.delete(key);
			if (error instanceof CredentialStoreMissingError) {
				logger.info("Stored credentials were removed; dropping the cached copy", {
					instanceUrl: origin
				});
				invalidateGeneration(origin, generationId);
				return;
			}
			logger.warn("Failed to persist accepted credential evidence", {
				credentials: origin,
				statusCode,
				error: getErrorMessage(error)
			});
		}
	})();
	evidenceInFlight.add(report);
	void report.finally(() => evidenceInFlight.delete(report));
	return report;
}

/** Wait for every accepted-evidence report in flight (tests, orderly shutdown). */
export async function settleAcceptedEvidence(): Promise<void> {
	while (evidenceInFlight.size > 0) await Promise.all([...evidenceInFlight]);
}

/**
 * Report rejection (or any status) for a generation and wait for the store's
 * answer; the caller decides what a failure means. A `stale_generation` or
 * `not_found` answer drops the cached secrets for that generation.
 */
export async function recordInstanceVerification(
	origin: string,
	generationId: string,
	statusCode: number
): Promise<Awaited<ReturnType<typeof recordCredentialVerification>>> {
	try {
		const result = await recordCredentialVerification(origin, generationId, statusCode, {
			timeoutMs: COMPANION_REQUEST_TIMEOUT_MS
		});
		if (result.kind === "stale_generation") invalidateGeneration(origin, generationId);
		return result;
	} catch (error) {
		if (error instanceof CredentialStoreMissingError)
			invalidateGeneration(origin, generationId);
		throw error;
	}
}

function buildContext(normalizedUrl: string, entry: InstanceEntry): InstanceContext {
	const { token, cookie, generationId } = entry;
	if (!token && !cookie) {
		throw new CredentialStoreResponseError(
			"credential_tombstone",
			`Credentials for instanceUrl="${normalizedUrl}" are empty in the companion credential store (${companionLocation()}). ` +
				`This is a rejected credential tombstone; re-authenticate with reauthenticate_instance.`
		);
	}
	// Identity only: credentials prove who is calling. Each request declares its
	// own content negotiation (Accept / Content-Type), so a credential can never
	// silently rewrite the media type a caller asked for.
	const authHeaders: Record<string, string> = {};
	if (token) authHeaders["X-UserToken"] = token;
	if (cookie) authHeaders["Cookie"] = cookie;
	return {
		baseUrl: normalizedUrl,
		authHeaders,
		credentialOrigin: normalizedUrl,
		generationId
	};
}
