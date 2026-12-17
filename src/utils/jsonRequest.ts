/**
 * JSON-expecting requests to a ServiceNow REST API.
 *
 * undici does not follow redirects, and a REST caller that only checks
 * `statusCode >= 400` hands a 3xx or an HTML page straight to `body.json()`,
 * which fails with `Unexpected token '<'`. A hibernated developer instance
 * does exactly this: its front end answers every path with a 302 to an
 * `iron_dome_hibernate_api/instance_not_available` page.
 */
import { request, type Dispatcher } from "undici";

export type NonJsonResponseKind =
	| "instance_unavailable"
	| "auth_redirect"
	| "redirect"
	| "auth_page"
	| "gateway_error"
	| "request_too_large"
	| "unexpected_content_type";

/** Where a hibernated or reclaimed developer instance redirects to. */
const INSTANCE_UNAVAILABLE_PATH = /iron_dome_hibernate_api|instance_not_available/i;
/** Login, SSO and OAuth entry points, as whole path segments or word parts. */
const AUTH_PATH = /(^|[/_.-])(login|logout|saml2?|sso|oauth|auth_redirect)([/_.-]|$)/i;
/** Markers of a ServiceNow (or IdP) login page served in place of the API. */
const AUTH_PAGE_BODY = /login\.do|name=["']?user_password|sysparm_login|SAMLRequest/i;
/** Enough of an HTML body to find a login form without buffering a large page. */
const BODY_SNIFF_LIMIT = 16 * 1024;

type RequestOptions = NonNullable<Parameters<typeof request<null>>[1]>;
type ResponseData = Dispatcher.ResponseData;

/**
 * The instance answered a JSON API call with a redirect or a non-JSON page.
 *
 * The code and kind are repeated in the message because tool handlers surface
 * failures as `Error: ${error}`, and a bare `code` property would never reach
 * the caller. Only the origin, status and redirect target (without its query
 * string) are reported; the body and request headers never are.
 */
export class NonJsonResponseError extends Error {
	readonly code = "non_json_response";
	readonly kind: NonJsonResponseKind;
	readonly instanceUrl: string;
	readonly statusCode: number;
	readonly contentType?: string;
	readonly location?: string;

	constructor(details: {
		kind: NonJsonResponseKind;
		instanceUrl: string;
		statusCode: number;
		contentType?: string;
		location?: string;
	}) {
		super(`non_json_response (${details.kind}): ${describe(details)}`);
		this.name = "NonJsonResponseError";
		this.kind = details.kind;
		this.instanceUrl = details.instanceUrl;
		this.statusCode = details.statusCode;
		this.contentType = details.contentType;
		this.location = details.location;
	}
}

function describe(d: {
	kind: NonJsonResponseKind;
	instanceUrl: string;
	statusCode: number;
	contentType?: string;
	location?: string;
}): string {
	const got = `${d.instanceUrl} answered HTTP ${d.statusCode}`;
	const target = d.location ? ` redirecting to ${d.location}` : "";
	const type = d.contentType ? ` with ${d.contentType}` : "";
	switch (d.kind) {
		case "instance_unavailable":
			return (
				`${got}${target}: the instance is hibernated or no longer available. ` +
				`Wake or re-provision it, then retry. Re-authenticating will not help.`
			);
		case "auth_redirect":
			return (
				`${got}${target}: the instance sent the API request to a login page, so the stored ` +
				`credentials are not accepted for REST calls. Re-authenticate with reauthenticate_instance and retry.`
			);
		case "auth_page":
			return (
				`${got}${type} containing a login page instead of JSON, so the stored credentials are not ` +
				`accepted for REST calls. Re-authenticate with reauthenticate_instance and retry.`
			);
		case "gateway_error":
			return (
				`${got}${type} from a proxy or gateway, not from the ServiceNow REST API. The instance may be ` +
				`starting, upgrading or down; retry later.`
			);
		case "request_too_large":
			return (
				`${got}: the request URL is too long for the instance (it refuses URLs over about 8 KB). ` +
				`Split the query into smaller calls, e.g. about 200 sys_ids per sys_idIN list.`
			);
		case "redirect":
			return `${got}${target} instead of JSON. Check that instanceUrl is the instance's canonical origin.`;
		case "unexpected_content_type":
			return (
				`${got}${type} instead of JSON (possibly a maintenance or proxy page). Check that instanceUrl ` +
				`points at a ServiceNow instance and that it is up.`
			);
	}
}

function header(response: ResponseData, name: string): string | undefined {
	const value = (response.headers as Record<string, string | string[] | undefined>)?.[name];
	return Array.isArray(value) ? value[0] : value;
}

/** The first `BODY_SNIFF_LIMIT` bytes of the body; the rest is discarded. */
async function sniffBody(response: ResponseData): Promise<string> {
	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for await (const chunk of response.body) {
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			chunks.push(buffer);
			size += buffer.length;
			if (size >= BODY_SNIFF_LIMIT) break;
		}
	} catch {
		// Classify with whatever was read.
	}
	await discardBody(response);
	return Buffer.concat(chunks).toString("utf8", 0, Math.min(size, BODY_SNIFF_LIMIT));
}

/** Consume the body so undici can release the connection. */
async function discardBody(response: ResponseData): Promise<void> {
	try {
		await response.body.dump();
	} catch {
		// Nothing left to release.
	}
}

function classifyRedirect(rawLocation: string | undefined, requestUrl: string) {
	if (!rawLocation) return { kind: "redirect" as const };
	let target: URL;
	try {
		target = new URL(rawLocation, requestUrl);
	} catch {
		return { kind: "redirect" as const, location: "(unparseable Location header)" };
	}
	// Only origin + path are reported or matched: the query string may carry
	// tokens, and a login RelayState may quote any path.
	const location = `${target.origin}${target.pathname}`;
	const kind: NonJsonResponseKind = INSTANCE_UNAVAILABLE_PATH.test(target.pathname)
		? "instance_unavailable"
		: AUTH_PATH.test(target.pathname)
			? "auth_redirect"
			: "redirect";
	return { kind, location };
}

/**
 * Throw `NonJsonResponseError` when a response to a JSON API call is a
 * redirect or a non-JSON page; otherwise return it untouched.
 *
 * 401 is passed through so the auth-retry wrapper can run its recovery, and a
 * 204 or a response without a Content-Type keeps the caller's own handling.
 */
export async function assertJsonResponse(
	response: ResponseData,
	requestUrl: string
): Promise<ResponseData> {
	const { statusCode } = response;
	if (statusCode === 401 || statusCode === 204) return response;

	const instanceUrl = new URL(requestUrl).origin;

	if (statusCode >= 300 && statusCode < 400) {
		const { kind, location } = classifyRedirect(header(response, "location"), requestUrl);
		await discardBody(response);
		throw new NonJsonResponseError({ kind, instanceUrl, statusCode, location });
	}

	const contentType = header(response, "content-type");
	if (!contentType || /\bjson\b/i.test(contentType)) return response;

	const mediaType = contentType.split(";")[0].trim();
	const body = await sniffBody(response);
	const kind: NonJsonResponseKind = AUTH_PAGE_BODY.test(body)
		? "auth_page"
		: statusCode === 414
			? "request_too_large"
			: statusCode >= 500
				? "gateway_error"
				: "unexpected_content_type";
	throw new NonJsonResponseError({ kind, instanceUrl, statusCode, contentType: mediaType });
}

/** Reads retried after a 429/503, at most. */
export const MAX_THROTTLE_RETRIES = 3;
/** A Retry-After longer than this is not waited out; the caller gets the error. */
export const MAX_THROTTLE_WAIT_MS = 20_000;

let sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Test hook: replace the delay used between throttle retries. */
export function setThrottleSleepForTests(fn: (ms: number) => Promise<void>): void {
	sleep = fn;
}

/**
 * How long to wait before retrying a throttled request, or null to give up.
 *
 * Rate-limit rules answer 429 with Retry-After in seconds; an exhausted
 * API semaphore queue answers 429 or 503, sometimes without it. Without the
 * header, back off exponentially with jitter.
 */
export function throttleDelayMs(retryAfter: string | undefined, attempt: number): number | null {
	if (retryAfter !== undefined && retryAfter.trim() !== "") {
		const seconds = Number(retryAfter);
		const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
		if (!Number.isFinite(ms)) return null;
		return ms > MAX_THROTTLE_WAIT_MS ? null : Math.max(0, ms);
	}
	return Math.min(MAX_THROTTLE_WAIT_MS, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

/**
 * undici `request()` for an endpoint that must answer in JSON. Use it inside
 * the `withAuthRetry` callback in place of `request()`.
 *
 * Throttled reads (429/503 on GET or HEAD) are retried up to
 * MAX_THROTTLE_RETRIES times, honouring Retry-After. Writes are never
 * retried here: a throttled POST may or may not have been applied, and only
 * the caller can check that.
 */
export async function requestJson(url: string, options: RequestOptions): Promise<ResponseData> {
	const method = String(options.method ?? "GET").toUpperCase();
	const retryable = method === "GET" || method === "HEAD";
	for (let attempt = 0; ; attempt++) {
		const response = await request<null>(url, options);
		if (
			retryable &&
			(response.statusCode === 429 || response.statusCode === 503) &&
			attempt < MAX_THROTTLE_RETRIES
		) {
			const delay = throttleDelayMs(header(response, "retry-after"), attempt);
			if (delay !== null) {
				await discardBody(response);
				await sleep(delay);
				continue;
			}
		}
		return assertJsonResponse(response, url);
	}
}
