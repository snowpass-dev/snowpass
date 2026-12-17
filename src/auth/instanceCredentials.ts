/**
 * The single instance-credentials service: every credential read in this
 * server goes through here.
 *
 * Credentials are keyed by instance origin and come from the native
 * browser-SSO capture (browserLogin.ts): a persistent-profile browser logs in
 * to the instance (silently when the profile still holds a session, through a
 * visible login window otherwise) and the captured `Cookie` + `X-UserToken`
 * pair identifies every request. Secrets live in memory only; safe metadata
 * (presence, capture time, verification evidence) persists via
 * localCredentialStore.ts.
 *
 * Read modes:
 *   - `listStoredInstances` / `peekStoredInstanceStatus`: safe metadata only,
 *     NEVER launch a browser.
 *   - `peekInstanceCredentials`: reads memory (plus metadata state), NEVER
 *     launches a browser.
 *   - `resolveInstanceContext`: action path. Tries a silent (headless)
 *     capture first, then the interactive login window. A rejected tombstone
 *     is surfaced, not silently re-captured.
 *   - `reauthenticateRejectedInstance`: 401 recovery path; may run the one
 *     interactive login the recovery is allowed.
 */
import { logger } from "@utils/logger.js";
import { getErrorMessage } from "@utils/error.js";
import { SNOWPASS_CONFIG } from "@config/index.js";
import { captureInstanceSession, INTERACTIVE_CAPTURE_TIMEOUT_MS } from "./browserLogin.js";
import {
	clearTombstone,
	dropSecret,
	entryState,
	getSecret,
	listInstanceSummaries,
	putSecret,
	recordVerification,
	clearAllSecrets,
	replaceSecretInMemory
} from "./localCredentialStore.js";
import {
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	normalizeOrigin,
	newGenerationId,
	type CredentialVerification,
	type SecretCredentialEntry,
	type SecretEntryState,
	type StoredInstanceSummary
} from "./storeTypes.js";

export {
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	normalizeOrigin
} from "./storeTypes.js";
export type {
	CredentialVerification,
	SecretCredentialEntry,
	SecretEntryState,
	StoredInstanceSummary
} from "./storeTypes.js";

/** Secret/generation entry for one origin. */
export type InstanceEntry = SecretCredentialEntry;

/** Peek-only result of reading the credential store for one instance. */
export interface InstancePeek {
	/** Normalized instance origin the peek was performed against. */
	instanceUrl: string;
	/** The stored entry, or null when nothing is held for this instance. */
	entry: InstanceEntry | null;
	/** Distinguishes a missing origin from a rejected, secret-less tombstone. */
	state: SecretEntryState;
}

/**
 * The per-request context an action runs with. `credentialOrigin` is set when
 * the credentials came from the origin-keyed store (so 401 recovery knows
 * where to report evidence); the startup AuthService fallback carries none.
 */
export interface InstanceContext {
	baseUrl: string;
	authHeaders: Record<string, string>;
	/** The origin whose stored entry supplied the credentials. */
	credentialOrigin?: string;
	generationId?: string;
	/**
	 * Set only by the 401 re-authentication when its own browser login just
	 * captured this generation. A refusal of such credentials cannot be
	 * staleness, which is how the terminal error tells the two apart.
	 */
	capturedByBrowser?: true;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
export const AUTH_TIMEOUT_MS = INTERACTIVE_CAPTURE_TIMEOUT_MS;

// Per-origin freshness marker: a secret older than CACHE_TTL_MS is re-verified
// by a silent capture on next resolve (the browser profile is the durable
// store; memory is just the fast path).
const freshness: Map<string, number> = new Map();

// Tracks in-progress browser auth flows so concurrent calls join instead of
// opening duplicate login windows.
const pendingAuthFlows: Map<string, Promise<InstanceEntry>> = new Map();

/** Join the in-progress flow for `key`, or start one with `start`. */
function joinOrStartAuthFlow(
	key: string,
	start: () => Promise<InstanceEntry>
): Promise<InstanceEntry> {
	const existing = pendingAuthFlows.get(key);
	if (existing) {
		logger.info("Joining in-progress browser auth flow", { flow: key });
		return existing;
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

/** Clear all in-memory credentials (tests, or when a full re-fetch is wanted). */
export function clearInstanceCredentialsCache(): void {
	clearAllSecrets();
	freshness.clear();
}

/**
 * Drop the cached entry for a single instance (in-memory only). The next
 * resolveInstanceContext re-derives it with a silent capture — useful after a
 * 401 so a browser-side session refresh is picked up without a login window.
 */
export function clearCachedInstanceCredentials(instanceUrl: string): void {
	try {
		const origin = normalizeInstanceUrl(instanceUrl);
		dropSecret(origin);
		freshness.delete(origin);
	} catch {
		// invalid URL — nothing to clear
	}
}

/**
 * Peek-only status for ONE named origin: safe metadata, never a browser.
 * Returns null when the origin has never been captured. A rejection tombstone
 * is NOT that case: it reports `credentialPresent: false` with rejected
 * evidence, so "never authenticated" and "was refused" stay distinguishable.
 */
export async function peekStoredInstanceStatus(
	instanceUrl: string
): Promise<StoredInstanceSummary | null> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	return listInstanceSummaries().find((i) => i.instanceUrl === normalized) ?? null;
}

/**
 * Peek-only credential lookup. NEVER launches a browser, NEVER polls. Status
 * and discovery tooling must use this; only action tools may trigger the
 * login flow via resolveInstanceContext.
 */
export async function peekInstanceCredentials(instanceUrl: string): Promise<InstancePeek> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	return {
		instanceUrl: normalized,
		entry: getSecret(normalized),
		state: entryState(normalized)
	};
}

/** Enumerate every known instance (peek-only safe metadata). */
export async function listStoredInstances(): Promise<StoredInstanceSummary[]> {
	return listInstanceSummaries();
}

/**
 * Record verification evidence for one origin + generation. A 2xx records
 * acceptance; anything else records a rejection, which clears the secret and
 * leaves a tombstone visible to list_instances.
 */
export async function recordCredentialVerification(
	origin: string,
	generationId: string,
	statusCode: number
): Promise<"recorded" | "superseded"> {
	return recordVerification(normalizeInstanceUrl(origin), generationId, statusCode);
}

/**
 * Run the browser capture for an origin: silent first (the persistent profile
 * usually still holds the SSO session), then — when allowed — the interactive
 * login window. Concurrent calls for the same origin join one flow.
 */
async function captureCredentials(
	normalizedUrl: string,
	allowInteractive: boolean
): Promise<InstanceEntry> {
	return joinOrStartAuthFlow(normalizedUrl, async () => {
		const silent = await captureInstanceSession(normalizedUrl, { interactive: false });
		if (silent) {
			storeEntry(silent);
			return silent;
		}
		if (!allowInteractive) {
			throw new CredentialStoreResponseError(
				"credentials_missing",
				`No stored session for "${normalizedUrl}" and silent login did not succeed. ` +
					`Retry with an interactive login allowed, or authenticate once with reauthenticate_instance.`
			);
		}
		logger.info("No live session — opening browser login window", {
			instanceUrl: normalizedUrl
		});
		const entry = await captureInstanceSession(normalizedUrl, { interactive: true });
		if (!entry) {
			throw new Error(
				`Authentication did not complete for "${normalizedUrl}". Complete the login in the ` +
					`browser window the server opened, then retry.`
			);
		}
		storeEntry(entry);
		return entry;
	});
}

function storeEntry(entry: InstanceEntry): void {
	clearTombstone(entry.instanceUrl);
	putSecret(entry);
	freshness.set(entry.instanceUrl, Date.now());
}

/**
 * Resolve auth headers and base URL for an instance keyed by its origin URL.
 * When no live credentials are held, runs the browser capture (silent first,
 * then an interactive login window).
 */
export async function resolveInstanceContext(instanceUrl: string): Promise<InstanceContext> {
	const normalized = normalizeInstanceUrl(instanceUrl);

	const cached = getSecret(normalized);
	const freshAt = freshness.get(normalized) ?? 0;
	if (cached && Date.now() - freshAt <= CACHE_TTL_MS) {
		return buildContext(normalized, cached);
	}
	if (cached) {
		// Stale but present: keep using it; the 401 recovery path re-captures
		// if the instance has actually ended the session.
		return buildContext(normalized, cached);
	}

	if (entryState(normalized) === "tombstone") {
		// A tombstone is deliberately not treated as a missing origin. Opening
		// another login window here would hide the last observed rejection.
		throw new CredentialStoreResponseError(
			"credential_tombstone",
			`credential_tombstone: the last credentials for "${normalized}" were rejected by the ` +
				`instance. Re-authenticate deliberately with reauthenticate_instance (or inspect ` +
				`list_instances for the recorded rejection) instead of retrying the action.`
		);
	}

	try {
		const entry = await captureCredentials(normalized, true);
		return buildContext(normalized, entry);
	} catch (error) {
		logger.error("Failed to obtain instance credentials", {
			instanceUrl: normalized,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Recover a named-instance action after its credential generation was
 * rejected. Only the 401 recovery path in withAuthRetry calls this — status
 * and discovery tooling stays peek-only. Runs the one interactive login the
 * recovery is allowed (after trying a silent capture), and marks the context
 * as browser-captured so a refusal of the fresh credentials is classed as
 * `fresh_capture` rather than staleness.
 */
export async function reauthenticateRejectedInstance(
	instanceUrl: string,
	rejectedGenerationId: string
): Promise<InstanceContext> {
	const normalized = normalizeInstanceUrl(instanceUrl);

	// Whatever is held is the generation the instance just refused.
	dropSecret(normalized);
	freshness.delete(normalized);

	const entry = await captureCredentials(normalized, true);
	if (entry.generationId === rejectedGenerationId) {
		// Defensive: a capture always mints a new generation; same ID means the
		// store was not actually refreshed.
		throw new CredentialStoreResponseError(
			"credential_rejected",
			`Re-authentication for "${normalized}" did not produce new credentials.`
		);
	}
	return { ...buildContext(normalized, entry), capturedByBrowser: true };
}

/**
 * Non-interactive re-read of one origin for the first step of 401 recovery:
 * drops the held entry, runs one silent capture, and returns a context only
 * when that succeeds. Never opens a login window — the recovery's single
 * interactive flow is reauthenticateRejectedInstance's.
 */
export async function refreshInstanceContext(instanceUrl: string): Promise<InstanceContext | null> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	dropSecret(normalized);
	freshness.delete(normalized);
	try {
		const entry = await captureCredentials(normalized, false);
		return buildContext(normalized, entry);
	} catch {
		return null;
	}
}

function buildContext(normalizedUrl: string, entry: InstanceEntry): InstanceContext {
	const { token, cookie, generationId } = entry;
	if (!token && !cookie) {
		throw new CredentialStoreResponseError(
			"credential_tombstone",
			`Credentials for instanceUrl="${normalizedUrl}" are empty. Re-authenticate with ` +
				`reauthenticate_instance.`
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

/**
 * Explicit, user-initiated re-authentication for one origin: always opens the
 * interactive login window (after clearing what is held), so the user can
 * switch accounts or recover from a tombstone.
 */
export async function reauthenticateInstanceInteractively(
	instanceUrl: string
): Promise<StoredInstanceSummary> {
	const normalized = normalizeInstanceUrl(instanceUrl);
	dropSecret(normalized);
	freshness.delete(normalized);
	clearTombstone(normalized);
	const entry = await joinOrStartAuthFlow(normalized, async () => {
		const captured = await captureInstanceSession(normalized, { interactive: true });
		if (!captured) {
			throw new Error(`Authentication did not complete for "${normalized}".`);
		}
		storeEntry(captured);
		return captured;
	});
	return {
		instanceUrl: normalized,
		credentialPresent: true,
		lastCapturedAt: entry.capturedAt,
		lastVerification: null
	};
}

/** Base URL + auth type guidance when no instanceUrl was given and no startup instance exists. */
export function missingInstanceGuidance(): string {
	return (
		"No instanceUrl was given and no startup instance is configured. Pass " +
		"instanceUrl: 'https://<instance>.service-now.com' on the tool call (browser-SSO login " +
		"is automatic), or configure SNOWPASS_BASE_URL (+ SNOWPASS_AUTH_TYPE for basic/token/oauth) and restart."
	);
}

/** Re-export kept for convenience in config-aware callers. */
export function configuredBaseOrigin(): string | null {
	return originOf(SNOWPASS_CONFIG.baseUrl);
}

/**
 * Adopt a session token the instance handed back on a 401.
 *
 * When the session is still valid but the X-UserToken sent is stale or
 * missing, ServiceNow answers 401 with `X-Is-Logged-In: true` and the
 * session's current token in `X-UserToken-Response` (verified on a live
 * instance; retrying with it succeeds). The adopted token is a new
 * credential generation, so the bounded recovery still sees it as different.
 * Returns null when the held entry has moved on since `ctx` was resolved.
 */
export function adoptRotatedToken(ctx: InstanceContext, token: string): InstanceContext | null {
	const origin = ctx.credentialOrigin;
	if (!origin || !ctx.generationId || !token) return null;
	const entry = getSecret(origin);
	if (!entry || entry.generationId !== ctx.generationId || entry.token === token) return null;
	const next: InstanceEntry = { ...entry, token, generationId: newGenerationId() };
	putSecret(next);
	freshness.set(origin, Date.now());
	return buildContext(origin, next);
}

/**
 * Apply re-issued cookie values from a response's Set-Cookie headers to the
 * held session, as a browser would. Only cookies already in the held Cookie
 * header are updated; nothing new is added and nothing is removed.
 */
export function refreshSessionCookies(
	ctx: InstanceContext,
	setCookie: string | string[] | undefined
): void {
	const origin = ctx.credentialOrigin;
	if (!origin || !ctx.generationId || !setCookie) return;
	const entry = getSecret(origin);
	if (!entry || entry.generationId !== ctx.generationId || !entry.cookie) return;
	const merged = mergeCookieHeader(
		entry.cookie,
		Array.isArray(setCookie) ? setCookie : [setCookie]
	);
	if (merged !== entry.cookie) replaceSecretInMemory({ ...entry, cookie: merged });
}

/** Exported for tests. */
export function mergeCookieHeader(cookieHeader: string, setCookies: string[]): string {
	const jar = cookieHeader
		.split(";")
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => {
			const eq = part.indexOf("=");
			return eq === -1
				? { name: part, value: "" }
				: { name: part.slice(0, eq), value: part.slice(eq + 1) };
		});
	for (const raw of setCookies) {
		const [pair, ...attrs] = raw.split(";");
		const eq = pair.indexOf("=");
		if (eq <= 0) continue;
		const name = pair.slice(0, eq).trim();
		const value = pair.slice(eq + 1).trim();
		const expired = attrs.some((attr) => {
			const [key, val = ""] = attr.split("=").map((x) => x.trim());
			if (/^max-age$/i.test(key)) return Number(val) <= 0;
			if (/^expires$/i.test(key)) return Date.parse(val) < Date.now();
			return false;
		});
		if (!value || expired) continue;
		const existing = jar.find((cookie) => cookie.name === name);
		if (existing) existing.value = value;
	}
	return jar.map(({ name, value }) => `${name}=${value}`).join("; ");
}
