/**
 * Decides what an instance page means for capture.
 *
 * The MCP server opens `<origin>/login.do?sysparm_url=%2Fsnmcp_capture`. That
 * login bounce renders an anonymous CSRF token, so it only marks the tab as
 * pending. The capture happens once the tab lands back on the instance after
 * SSO: on the capture page itself, or on whatever page SSO drops the user on,
 * as long as it is not an SSO, MFA or logout hop.
 */

import { CAPTURE_PATH } from "./constants.js";

// SSO, MFA and logout hops can render an anonymous g_ck, so a pending tab
// never captures on them: login*, logout*, saml*, sso*, external_logout*,
// auth_redirect*, validate_multifactor* pages, and portal login/logout pages
// (`?id=login`, `?id=csm_login`, `?id=logout`, ...).
const SSO_HOP_PATH =
	/^\/(?:login|logout|saml|sso|external_logout|auth_redirect|validate_multifactor)[\w.-]*$/i;
const PORTAL_SSO_HOP_ID = /(?:^|_)log(?:in|out)$/i;

function parseUrl(href) {
	try {
		return new URL(href);
	} catch (_) {
		return null;
	}
}

/**
 * The instance origin for a page URL: any https origin, or http://localhost
 * for development instances. Null for everything else.
 */
export function instanceOrigin(href) {
	const url = parseUrl(href);
	if (!url) return null;
	if (url.protocol === "https:") return url.origin;
	if (url.protocol === "http:" && url.hostname === "localhost") return url.origin;
	return null;
}

function isCapturePathname(pathname) {
	return pathname === CAPTURE_PATH || pathname === `${CAPTURE_PATH}.do`;
}

/**
 * Decode a sysparm_url / uri value until it stops changing, so both
 * `/snmcp_capture` and `%2Fsnmcp_capture` (and a double-encoded form) resolve
 * to the same target. URLSearchParams has already decoded it once.
 */
function decodeTarget(value) {
	let current = value;
	for (let i = 0; i < 3; i += 1) {
		let next;
		try {
			next = decodeURIComponent(current);
		} catch (_) {
			return current;
		}
		if (next === current) return current;
		current = next;
	}
	return current;
}

/** True when `value` names the capture page on `origin`. */
function targetsCapturePage(value, origin) {
	if (!value) return false;
	try {
		const target = new URL(decodeTarget(value), origin);
		return target.origin === origin && isCapturePathname(target.pathname);
	} catch (_) {
		return false;
	}
}

/**
 * Classify a page URL:
 *   - `{ kind: 'capture', origin }` for the capture page, directly, with a
 *     `.do` suffix, or through `nav_to.do?uri=`
 *   - `{ kind: 'loginBounce', origin }` for `/login.do?sysparm_url=<capture>`
 *     (encoded or not); never a capture
 *   - `null` for anything else
 */
export function classifyPage(href) {
	const origin = instanceOrigin(href);
	if (!origin) return null;
	const url = new URL(href);

	if (url.pathname === "/login.do") {
		return targetsCapturePage(url.searchParams.get("sysparm_url"), origin)
			? { kind: "loginBounce", origin }
			: null;
	}
	if (isCapturePathname(url.pathname)) return { kind: "capture", origin };
	if (url.pathname === "/nav_to.do") {
		return targetsCapturePage(url.searchParams.get("uri"), origin)
			? { kind: "capture", origin }
			: null;
	}
	return null;
}

/** True for SSO, MFA and logout hops where a capture must not run. */
export function isSsoHopPage(href) {
	const url = parseUrl(href);
	if (!url) return true;
	return (
		SSO_HOP_PATH.test(url.pathname) || PORTAL_SSO_HOP_ID.test(url.searchParams.get("id") || "")
	);
}

/** The URL that starts a capture for `origin`: the login bounce to the capture page. */
export function captureUrl(origin) {
	return `${origin}/login.do?sysparm_url=${encodeURIComponent(CAPTURE_PATH)}`;
}

/**
 * Parse what a user typed as an instance: a full URL, a host, or a bare
 * instance name (`acme` → https://acme.service-now.com). Returns the origin or
 * null.
 */
export function parseInstanceInput(input) {
	if (typeof input !== "string") return null;
	const text = input.trim();
	if (!text || text.length > 256) return null;
	if (/^[a-z0-9][a-z0-9-]*$/i.test(text)) {
		return `https://${text.toLowerCase()}.service-now.com`;
	}
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
	return instanceOrigin(withScheme);
}
