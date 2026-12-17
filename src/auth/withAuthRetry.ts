/**
 * Wraps an HTTP request with automatic re-auth on 401.
 *
 * On 401, the wrapper picks ONE recovery path and then stops:
 *
 *   1. **In-memory cache bust + non-interactive re-read.** The MCP server
 *      caches creds for 5 minutes; the companion may have fresher creds that
 *      were just synced (e.g., the user clicked the browser extension's MCP
 *      button or the extension auto-synced after detecting a token refresh).
 *      We blow away the in-memory cache, read the store once — never opening a
 *      browser — and compare the opaque generation IDs. If the generation
 *      changed, retry with it — done.
 *
 *   2. **Generation-safe rejection + one browser re-authentication.** The same
 *      generation (or a re-resolve that failed) means the 401 belongs to the
 *      credentials we just used. Record that rejection through the companion, which clears the secrets and leaves a rejection tombstone, then
 *      recover through the existing browser-auth flow exactly once and retry
 *      with the generation it captures. Nothing is deleted: a tombstone keeps
 *      the last observed rejection visible.
 *
 * Either way there is exactly one ServiceNow retry and at most one browser tab:
 * step 1 is read-only, so step 2's flow is the only one that can open. If that retry is also
 * refused, the action ends there: the retried generation is tombstoned
 * (conditionally, so credentials stored after the retry began survive), no
 * second browser flow opens, and the caller gets a stable
 * `credential_rejected` reason instead of a response it would have to guess
 * about.
 *
 * Unlike accepted evidence, the rejection write is not best effort — it is the
 * only thing that stops this action from reusing a refused generation, so a
 * failed write fails the recovery rather than claiming stale credentials were
 * removed. The one exception is an entry the store no longer holds at all
 * (`not_found`): nothing is left to reuse, so recovery continues.
 *
 * For requests without `instanceUrl` (server-startup-configured instance via
 * AuthService), no retry happens — those auth providers handle their own
 * refresh logic. A default instance without credentials (SNC_BASE_URL only)
 * is served by its browser session and gets the same recovery as a call that
 * named it.
 */
import type { Dispatcher } from "undici";
import { SNC_CONFIG } from "../config/index.js";
import { browserSessionDefaultInstance } from "../config/env.js";
import { resolveContext } from "./contextResolver.js";
import {
	clearCachedInstanceCredentials,
	reauthenticateRejectedInstance,
	refreshInstanceContext,
	recordInstanceVerification,
	reportAcceptedEvidence,
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	InstanceContext
} from "./instanceCredentials.js";
import { CAPTURE_PATH } from "./capturePath.js";
import { logger } from "../utils/index.js";

export type RequestFn = (ctx: InstanceContext) => Promise<Dispatcher.ResponseData>;

/**
 * Which 401 ended the action, as far as the MCP can tell them apart. Every
 * refusal still carries the one stable `credential_rejected` code.
 *
 * - `stale`: the retry used a generation the store already held (an external
 *   sync, or one stored while re-authentication began). It may simply have
 *   expired too, so a new login can fix it.
 * - `fresh_capture`: the retry used the generation the recovery's browser
 *   login just captured. Credentials seconds old are not stale, so the instance
 *   most likely refuses browser-session credentials for these requests (an
 *   auth policy or access rule). One sample cannot rule out an incomplete
 *   capture, so the message hedges rather than forbidding another login.
 *
 * A credential from another instance is not a class here: the store is keyed
 * by origin.
 */
export type CredentialRefusal = "stale" | "fresh_capture";

/**
 * The terminal outcome of the bounded 401 recovery: the one permitted retry
 * used a different credential generation and the instance refused that too.
 *
 * The `credential_rejected` reason is the machine-readable part and is also
 * repeated in the message, because tool handlers surface failures as
 * `Error: ${error}` and a bare `code` property would never reach the caller.
 * The guidance replaces the retry loop this recovery deliberately refuses to
 * run a second time, and depends on `refusal`: only a stale refusal is worth
 * another login.
 */
export class CredentialRejectedError extends Error {
	readonly code = "credential_rejected";

	constructor(
		instanceUrl: string,
		readonly refusal: CredentialRefusal = "stale"
	) {
		super(rejectionMessage(instanceUrl, refusal));
		this.name = "CredentialRejectedError";
	}
}

function rejectionMessage(instanceUrl: string, refusal: CredentialRefusal): string {
	const refused = `the stored credentials for instanceUrl="${instanceUrl}"`;

	if (refusal === "fresh_capture") {
		return (
			`credential_rejected: ServiceNow refused ${refused}, including the credentials captured by the ` +
			`browser login that just completed. Credentials that new are not stale, so ${instanceUrl} most ` +
			`likely refuses browser-session credentials for these API requests (for example an authentication ` +
			`policy or access rule), and another login is unlikely to help unless the capture was incomplete. ` +
			`Recovery stopped without opening a second browser session, and list_instances now shows the ` +
			`rejection for this origin. ` +
			`Ask the instance administrator whether your account may call these APIs with a browser session, ` +
			`or, if the instance allows basic, token, or OAuth API access, make it the server's startup ` +
			`instance (SNC_BASE_URL and SNC_AUTH_TYPE, then restart the server) and call the tool without ` +
			`instanceUrl.`
		);
	}

	return (
		`credential_rejected: ServiceNow refused ${refused} both on the first attempt and on the one ` +
		`permitted re-authentication retry. Recovery stopped there without opening a second browser ` +
		`session, so repeating this action will fail the same way. ` +
		`Call list_instances to inspect credentialPresent and lastVerification for this origin, then ` +
		`re-authenticate the instance with reauthenticate_instance (or open ${instanceUrl}${CAPTURE_PATH} ` +
		`in your browser, or use the "Connect to servicenow-mcp" button of the MCP Connector for ServiceNow ` +
		`browser extension) before retrying.`
	);
}

/**
 * One instance's credentials, as the recovery core sees them.
 */
interface CredentialAdapter {
	/** Human-readable identity for logs: the origin. */
	readonly label: string;
	resolve(): Promise<InstanceContext>;
	/** Read-only re-read after a 401: never opens a browser; null when nothing usable is stored. */
	refresh(): Promise<InstanceContext | null>;
	clearCache(): void;
	/** Whether `ctx` names a generation that evidence can be recorded for. */
	identifies(ctx: InstanceContext): boolean;
	/** Report evidence for `ctx`'s generation to the verification route and wait for it. */
	recordVerification(ctx: InstanceContext, statusCode: number): Promise<unknown>;
	/** Report a success for `ctx`'s generation in the background (debounced, never rejects). */
	reportAccepted(ctx: InstanceContext, statusCode: number): void;
	reauthenticate(rejectedGenerationId: string): Promise<InstanceContext>;
	rejected(refusal: CredentialRefusal): CredentialRejectedError;
}

function instanceAdapter(instanceUrl: string): CredentialAdapter {
	return {
		label: instanceUrl,
		resolve: () => resolveContext(instanceUrl),
		refresh: () => refreshInstanceContext(instanceUrl),
		clearCache: () => clearCachedInstanceCredentials(instanceUrl),
		identifies: (ctx) => !!ctx.credentialOrigin && !!ctx.generationId,
		recordVerification: (ctx, statusCode) =>
			recordInstanceVerification(
				ctx.credentialOrigin as string,
				ctx.generationId as string,
				statusCode
			),
		reportAccepted: (ctx, statusCode) => {
			void reportAcceptedEvidence(
				ctx.credentialOrigin as string,
				ctx.generationId as string,
				statusCode
			);
		},
		reauthenticate: (rejectedGenerationId) =>
			reauthenticateRejectedInstance(instanceUrl, rejectedGenerationId),
		rejected: (refusal) => new CredentialRejectedError(instanceUrl, refusal)
	};
}

function sameCredentialGeneration(a: InstanceContext, b: InstanceContext): boolean {
	// A named action must never fall back to comparing secret values. If the
	// store read did not supply generation IDs, treating the contexts as equal
	// could silently reuse a different credential generation.
	return !!a.generationId && !!b.generationId && a.generationId === b.generationId;
}

/**
 * Record acceptance after a successful request. Evidence persistence is
 * deliberately best effort and off the response path: the report runs in the
 * background, at most once per generation every few minutes
 * (reportAcceptedEvidence), so the ServiceNow response never waits for the
 * companion and stays successful when the store is unavailable or unwritable.
 */
function reportAccepted(creds: CredentialAdapter, ctx: InstanceContext, statusCode: number): void {
	if (!creds.identifies(ctx) || statusCode < 200 || statusCode >= 300) {
		return;
	}
	creds.reportAccepted(ctx, statusCode);
}

/**
 * Record that the instance refused the generation that just answered 401, and
 * return the generation it was recorded against. The store applies the
 * transition conditionally on the generation ID, so a generation that has
 * already been superseded is left alone.
 *
 * This write is mandatory: without it the store would still hold a credential
 * the instance has rejected, and the recovery below would have no reason to
 * consider that generation refused. A failure therefore propagates and stops
 * recovery instead of silently continuing.
 */
async function reportRejected(
	creds: CredentialAdapter,
	ctx: InstanceContext,
	statusCode: number
): Promise<string> {
	if (!creds.identifies(ctx)) {
		throw new CredentialStoreResponseError(
			"credential_generation_unknown",
			`Cannot record a rejected credential generation for "${ctx.baseUrl}": ` +
				`the local credential server did not report a generation ID. ` +
				`Recovery stopped so the refused credentials are not reused.`
		);
	}
	try {
		await creds.recordVerification(ctx, statusCode);
	} catch (error) {
		// An entry that no longer exists cannot be reused, which is all this
		// write guarantees; any other failure still stops recovery.
		if (!(error instanceof CredentialStoreMissingError)) throw error;
		logger.info("Rejected credentials were already removed from the store", {
			credentials: creds.label
		});
	}
	return ctx.generationId as string;
}

/** Free the socket before touching credentials or issuing another request. */
async function drainBody(response: Dispatcher.ResponseData): Promise<void> {
	try {
		await response.body.dump();
	} catch {
		// no-op
	}
}

/** Re-read after a 401; a failed read is not fatal, it just skips step 1. */
async function reResolve(creds: CredentialAdapter): Promise<InstanceContext | null> {
	try {
		return await creds.refresh();
	} catch (error) {
		logger.warn("Re-resolve failed during 401 recovery — falling through to browser re-auth", {
			credentials: creds.label,
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/**
 * End the action when the retried generation is refused as well. The retry's
 * own body is drained before the store is touched, and the rejection is
 * recorded for that exact generation only: a generation the store has already
 * superseded is a no-op there, so credentials written after the retry began
 * are neither cleared nor replaced.
 *
 * No browser flow runs from here. The one permitted recovery has been spent,
 * and a second one would let a single action block indefinitely. The refusal
 * is classed by where the retried generation came from: one the browser login
 * just captured cannot be stale.
 */
async function terminateRejectedRetry(
	creds: CredentialAdapter,
	ctx: InstanceContext,
	response: Dispatcher.ResponseData
): Promise<never> {
	await drainBody(response);
	logger.info("Retried request was also refused — stopping recovery", {
		credentials: creds.label
	});
	await reportRejected(creds, ctx, 401);
	throw creds.rejected(ctx.capturedByBrowser ? "fresh_capture" : "stale");
}

/** The single retry of the action, with evidence for the generation it used. */
async function retryWith(
	creds: CredentialAdapter,
	fn: RequestFn,
	ctx: InstanceContext
): Promise<Dispatcher.ResponseData> {
	logger.info("Retrying the request with recovered credentials", { credentials: creds.label });
	const response = await fn(ctx);
	if (response.statusCode === 401) {
		return terminateRejectedRetry(creds, ctx, response);
	}
	reportAccepted(creds, ctx, response.statusCode);
	return response;
}

/** The bounded 401 recovery. */
async function recoverUnauthorized(
	creds: CredentialAdapter,
	fn: RequestFn,
	ctx: InstanceContext,
	response: Dispatcher.ResponseData
): Promise<Dispatcher.ResponseData> {
	await drainBody(response);

	logger.info("Got 401 — busting in-memory cache and checking local server for fresher creds", {
		credentials: creds.label
	});

	// Step 1: bust in-memory cache and re-resolve. The companion may have
	// fresher creds (manual MCP-button sync, extension auto-sync, etc.). If
	// this re-resolve throws (transient network blip on the companion,
	// malformed response, etc.) we deliberately swallow and fall
	// through to step 2 — better to attempt browser re-auth than to abandon
	// recovery.
	creds.clearCache();
	const newCtx = await reResolve(creds);

	if (newCtx && !sameCredentialGeneration(ctx, newCtx)) {
		logger.info("Local server returned a newer credential generation — retrying with it", {
			credentials: creds.label
		});
		return retryWith(creds, fn, newCtx);
	}

	// Step 2: the instance refused the generation we used. Record that before
	// any recovery, so the refusal is persisted even if the browser flow is
	// slow, abandoned, or never completes.
	const rejectedGenerationId = await reportRejected(creds, ctx, 401);
	logger.info("Credential generation rejected — triggering browser re-auth", {
		credentials: creds.label
	});
	const recovered = await creds.reauthenticate(rejectedGenerationId);
	return retryWith(creds, fn, recovered);
}

async function withRecovery(
	creds: CredentialAdapter,
	fn: RequestFn
): Promise<Dispatcher.ResponseData> {
	const ctx = await creds.resolve();
	const response = await fn(ctx);
	if (response.statusCode !== 401) {
		reportAccepted(creds, ctx, response.statusCode);
		return response;
	}
	return recoverUnauthorized(creds, fn, ctx, response);
}

/**
 * Run a request against a named instance. With `instanceUrl`
 * undefined the startup AuthService context is used and no recovery runs.
 */
export async function withAuthRetry(
	instanceUrl: string | undefined,
	fn: RequestFn
): Promise<Dispatcher.ResponseData> {
	if (!instanceUrl) {
		const browserDefault = browserSessionDefaultInstance(SNC_CONFIG);
		if (browserDefault) return withRecovery(instanceAdapter(browserDefault), fn);
		return fn(await resolveContext(undefined));
	}
	return withRecovery(instanceAdapter(instanceUrl), fn);
}
