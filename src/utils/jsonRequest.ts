/**
 * JSON-expecting requests to a ServiceNow REST API.
 *
 * undici does not follow redirects, and a REST caller that only checks
 * `statusCode >= 400` hands a 3xx or an HTML page straight to `body.json()`,
 * which fails with `Unexpected token '<'`. A hibernated or reclaimed instance
 * can do exactly this: its front end answers every path with a 302 to an
 * "instance not available" / hibernation page.
 */
import { request, type Dispatcher } from "undici";
import { CAPTURE_PATH } from "../auth/capturePath.js";

export type NonJsonResponseKind =
	| "instance_unavailable"
	| "auth_redirect"
	| "redirect"
	| "auth_page"
	| "gateway_error"
	| "unexpected_content_type";

/** Where a hibernated or reclaimed instance redirects to. */
const INSTANCE_UNAVAILABLE_PATH = /hibernat|instance_not_available/i;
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
				`credentials are not accepted for REST calls. Re-authenticate (reauthenticate_instance, open ` +
				`${d.instanceUrl}${CAPTURE_PATH}, or use the "Connect to servicenow-mcp" button of the ServiceNow MCP ` +
				`Connector browser extension) and retry.`
			);
		case "auth_page":
			return (
				`${got}${type} containing a login page instead of JSON, so the stored credentials are not ` +
				`accepted for REST calls. Re-authenticate (reauthenticate_instance, open ${d.instanceUrl}${CAPTURE_PATH}, ` +
				`or use the "Connect to servicenow-mcp" button of the MCP Connector for ServiceNow browser extension) and retry.`
			);
		case "gateway_error":
			return (
				`${got}${type} from a proxy or gateway, not from the ServiceNow REST API. The instance may be ` +
				`starting, upgrading or down; retry later.`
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
		: statusCode >= 500
			? "gateway_error"
			: "unexpected_content_type";
	throw new NonJsonResponseError({ kind, instanceUrl, statusCode, contentType: mediaType });
}

/**
 * undici `request()` for an endpoint that must answer in JSON. Use it inside
 * the `withAuthRetry` callback in place of `request()`.
 */
export async function requestJson(url: string, options: RequestOptions): Promise<ResponseData> {
	return assertJsonResponse(await request<null>(url, options), url);
}
