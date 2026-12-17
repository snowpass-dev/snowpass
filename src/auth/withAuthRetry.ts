/**
 * Wraps an HTTP request with automatic re-auth on 401.
 *
 * Step 0, before either path: when the 401 says the session is still logged
 * in (`X-Is-Logged-In: true`) and carries a different token in
 * `X-UserToken-Response`, only the X-UserToken was stale. Adopt that token as
 * a new generation and retry once, with no browser at all. If that retry is
 * refused, recovery continues below with the adopted context.
 *
 * On 401, the wrapper otherwise picks ONE recovery path and then stops:
 *
 *   1. **Cache bust + silent re-capture.** The browser profile may hold a
 *      fresher session than the one in memory (the instance rolled the
 *      session, or the user logged in again in the capture browser). Drop the
 *      held entry, run one headless capture — never a visible window — and
 *      compare the opaque generation IDs. If the generation changed, retry
 *      with it — done.
 *
 *   2. **Generation-safe rejection + one interactive re-authentication.** The
 *      same generation (or a silent capture that failed) means the 401
 *      belongs to the credentials we just used. Record that rejection (which
 *      clears the secret and leaves a tombstone), then run the interactive
 *      login exactly once and retry with the generation it captures. Nothing
 *      is deleted: the tombstone keeps the last observed rejection visible.
 *
 * Either way there is exactly one ServiceNow retry and at most one login
 * window. If that retry is also refused, the action ends there with a stable
 * `credential_rejected` reason.
 *
 * Unlike accepted evidence, the rejection write is not best effort — it is the
 * only thing that stops this action from reusing a refused generation, so a
 * failed write fails the recovery. The one exception is an entry that no
 * longer exists (`CredentialStoreMissingError`): nothing is left to reuse, so
 * recovery continues.
 *
 * For requests without `instanceUrl` where the startup auth is basic, token
 * or oauth (via AuthService), no recovery runs — those providers handle their
 * own refresh logic.
 */
import type { Dispatcher } from "undici";
import { resolveContext } from "./contextResolver.js";
import {
	clearCachedInstanceCredentials,
	reauthenticateRejectedInstance,
	refreshInstanceContext,
	recordCredentialVerification,
	adoptRotatedToken,
	refreshSessionCookies,
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	InstanceContext
} from "./instanceCredentials.js";
import { logger } from "../utils/logger.js";

export type RequestFn = (ctx: InstanceContext) => Promise<Dispatcher.ResponseData>;

/**
 * Which 401 ended the action, as far as the MCP can tell them apart. Every
 * refusal still carries the one stable `credential_rejected` code.
 *
 * - `stale`: the retry used a generation that was already held (a silent
 *   re-capture). It may simply have expired too, so a new login can fix it.
 * - `fresh_capture`: the retry used the generation the recovery's interactive
 *   login just captured. Credentials seconds old are not stale, so the
 *   instance most likely refuses browser-session credentials for these
 *   requests (an auth policy or access rule). One sample cannot rule out an
 *   incomplete capture, so the message hedges rather than forbidding another
 *   login.
 */
export type CredentialRefusal = "stale" | "fresh_capture";

/**
 * The terminal outcome of the bounded 401 recovery: the one permitted retry
 * used a different credential generation and the instance refused that too.
 *
 * The `credential_rejected` reason is the machine-readable part and is also
 * repeated in the message, because tool handlers surface failures as
 * `Error: ${error}` and a bare `code` property would never reach the caller.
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
			`Recovery stopped without opening a second login window, and list_instances now shows the ` +
			`rejection for this origin. Ask the instance administrator whether your account may call these ` +
			`APIs with a browser session, or, if the instance allows basic, token, or OAuth API access, make ` +
			`it the server's startup instance (SNOWPASS_BASE_URL and SNOWPASS_AUTH_TYPE, then restart the server) and ` +
			`call the tool without instanceUrl.`
		);
	}

	return (
		`credential_rejected: ServiceNow refused ${refused} both on the first attempt and on the one ` +
		`permitted re-authentication retry. Recovery stopped there without opening a second login ` +
		`window, so repeating this action will fail the same way. Call list_instances to inspect ` +
		`credentialPresent and lastVerification for this origin, then re-authenticate the instance ` +
		`with reauthenticate_instance before retrying.`
	);
}

function sameCredentialGeneration(a: InstanceContext, b: InstanceContext): boolean {
	// A named action must never fall back to comparing secret values. If a
	// read did not supply generation IDs, treating the contexts as equal
	// could silently reuse a different credential generation.
	return !!a.generationId && !!b.generationId && a.generationId === b.generationId;
}

function identifies(ctx: InstanceContext): boolean {
	return !!ctx.credentialOrigin && !!ctx.generationId;
}

/**
 * Record acceptance after a successful request. Evidence persistence is
 * deliberately best effort: the ServiceNow response remains successful even
 * when the local metadata file is unwritable.
 */
async function reportAccepted(ctx: InstanceContext, statusCode: number): Promise<void> {
	if (!identifies(ctx) || statusCode < 200 || statusCode >= 300) {
		return;
	}
	try {
		await recordCredentialVerification(
			ctx.credentialOrigin as string,
			ctx.generationId as string,
			statusCode
		);
	} catch (error) {
		logger.warn("Failed to persist accepted credential evidence", {
			credentials: ctx.credentialOrigin,
			statusCode,
			error: error instanceof Error ? error.message : String(error)
		});
	}
}

/**
 * Record that the instance refused the generation that just answered 401, and
 * return the generation it was recorded against. The store applies the
 * transition conditionally on the generation ID, so a generation that has
 * already been superseded is left alone.
 *
 * This write is mandatory: without it the store would still hold a credential
 * the instance has rejected. A failure therefore propagates and stops
 * recovery instead of silently continuing.
 */
async function reportRejected(ctx: InstanceContext, statusCode: number): Promise<string> {
	if (!identifies(ctx)) {
		throw new CredentialStoreResponseError(
			"credential_generation_unknown",
			`Cannot record a rejected credential generation for "${ctx.baseUrl}": ` +
				`the context carries no generation ID. ` +
				`Recovery stopped so the refused credentials are not reused.`
		);
	}
	try {
		await recordCredentialVerification(
			ctx.credentialOrigin as string,
			ctx.generationId as string,
			statusCode
		);
	} catch (error) {
		// An entry that no longer exists cannot be reused, which is all this
		// write guarantees; any other failure still stops recovery.
		if (!(error instanceof CredentialStoreMissingError)) throw error;
		logger.info("Rejected credentials were already removed from the store", {
			credentials: ctx.credentialOrigin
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
async function reResolve(instanceUrl: string): Promise<InstanceContext | null> {
	try {
		return await refreshInstanceContext(instanceUrl);
	} catch (error) {
		logger.warn("Re-resolve failed during 401 recovery — falling through to re-auth", {
			credentials: instanceUrl,
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/**
 * End the action when the retried generation is refused as well. The retry's
 * own body is drained before the store is touched, and the rejection is
 * recorded for that exact generation only. No login window opens from here.
 */
async function terminateRejectedRetry(
	instanceUrl: string,
	ctx: InstanceContext,
	response: Dispatcher.ResponseData
): Promise<never> {
	await drainBody(response);
	logger.info("Retried request was also refused — stopping recovery", {
		credentials: instanceUrl
	});
	await reportRejected(ctx, 401);
	throw new CredentialRejectedError(
		instanceUrl,
		ctx.capturedByBrowser ? "fresh_capture" : "stale"
	);
}

/** The single retry of the action, with evidence for the generation it used. */
async function retryWith(
	instanceUrl: string,
	fn: RequestFn,
	ctx: InstanceContext
): Promise<Dispatcher.ResponseData> {
	logger.info("Retrying the request with recovered credentials", { credentials: instanceUrl });
	const response = await fn(ctx);
	if (response.statusCode === 401) {
		return terminateRejectedRetry(instanceUrl, ctx, response);
	}
	await reportAccepted(ctx, response.statusCode);
	return response;
}

function headerValue(response: Dispatcher.ResponseData, name: string): string | undefined {
	const value = (response.headers as Record<string, string | string[] | undefined>)?.[name];
	return Array.isArray(value) ? value[0] : value;
}

/** Keep the held session in step with cookies the instance re-issued. */
function syncCookies(ctx: InstanceContext, response: Dispatcher.ResponseData): void {
	try {
		refreshSessionCookies(
			ctx,
			(response.headers as Record<string, string | string[] | undefined>)?.["set-cookie"]
		);
	} catch (error) {
		logger.debug("Cookie refresh skipped", {
			error: error instanceof Error ? error.message : String(error)
		});
	}
}

/**
 * Step 0 of recovery: the session is alive and the instance handed back its
 * current token. Adopt it and retry once, without any browser. Returns null
 * when the 401 is not that case or the retry was refused too (the caller then
 * runs the normal recovery with the context returned in `ctx`).
 */
async function tryRotatedToken(
	ctx: InstanceContext,
	fn: RequestFn,
	response: Dispatcher.ResponseData
): Promise<{
	response: Dispatcher.ResponseData | null;
	ctx: InstanceContext;
	failed?: Dispatcher.ResponseData;
}> {
	const loggedIn = headerValue(response, "x-is-logged-in") === "true";
	const rotated = headerValue(response, "x-usertoken-response");
	if (!loggedIn || !rotated || rotated === ctx.authHeaders["X-UserToken"]) {
		return { response: null, ctx };
	}
	const adopted = adoptRotatedToken(ctx, rotated);
	if (!adopted) return { response: null, ctx };
	await drainBody(response);
	logger.info("Session still valid; retrying with the token the instance returned", {
		credentials: ctx.credentialOrigin
	});
	const retried = await fn(adopted);
	if (retried.statusCode !== 401) {
		syncCookies(adopted, retried);
		await reportAccepted(adopted, retried.statusCode);
		return { response: retried, ctx: adopted };
	}
	return { response: null, ctx: adopted, failed: retried };
}

/** The bounded 401 recovery. */
async function recoverUnauthorized(
	instanceUrl: string,
	fn: RequestFn,
	ctx: InstanceContext,
	response: Dispatcher.ResponseData
): Promise<Dispatcher.ResponseData> {
	await drainBody(response);

	logger.info("Got 401 — dropping held credentials and trying a silent re-capture", {
		credentials: instanceUrl
	});

	// Step 1: bust the in-memory entry and silently re-capture. The browser
	// profile may hold a fresher session. If this throws we deliberately
	// swallow and fall through to step 2 — better to attempt the interactive
	// re-auth than to abandon recovery.
	clearCachedInstanceCredentials(instanceUrl);
	const newCtx = await reResolve(instanceUrl);

	if (newCtx && !sameCredentialGeneration(ctx, newCtx)) {
		logger.info("Silent re-capture produced a newer credential generation — retrying with it", {
			credentials: instanceUrl
		});
		return retryWith(instanceUrl, fn, newCtx);
	}

	// Step 2: the instance refused the generation we used. Record that before
	// any recovery, so the refusal is persisted even if the login flow is
	// slow, abandoned, or never completes.
	const rejectedGenerationId = await reportRejected(ctx, 401);
	logger.info("Credential generation rejected — opening interactive re-auth", {
		credentials: instanceUrl
	});
	const recovered = await reauthenticateRejectedInstance(instanceUrl, rejectedGenerationId);
	return retryWith(instanceUrl, fn, recovered);
}

/**
 * Run a request on the origin-keyed credential store. With `instanceUrl`
 * undefined the startup context is used; when that context itself came from
 * the origin-keyed store (browser auth), the same recovery applies, otherwise
 * (basic/token/oauth) no recovery runs.
 */
export async function withAuthRetry(
	instanceUrl: string | undefined,
	fn: RequestFn
): Promise<Dispatcher.ResponseData> {
	const ctx = await resolveContext(instanceUrl);
	const effectiveUrl = instanceUrl ?? ctx.credentialOrigin;
	if (!effectiveUrl || !ctx.credentialOrigin) {
		// AuthService-backed context (basic/token/oauth): no recovery here.
		return fn(ctx);
	}
	const response = await fn(ctx);
	if (response.statusCode !== 401) {
		syncCookies(ctx, response);
		await reportAccepted(ctx, response.statusCode);
		return response;
	}
	const rotation = await tryRotatedToken(ctx, fn, response);
	if (rotation.response) return rotation.response;
	return recoverUnauthorized(effectiveUrl, fn, rotation.ctx, rotation.failed ?? response);
}
