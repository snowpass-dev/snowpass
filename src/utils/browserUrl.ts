/**
 * Guard for URLs handed to the OS "open in browser" command.
 *
 * Browser tabs are opened through a shell (`open "<url>"`, `xdg-open`,
 * `start`), and the URL often comes from a tool's `instanceUrl` argument.
 * `new URL()` keeps characters such as `$`, backticks, `;` and `"` in a
 * hostname, so a parsed origin is not shell-safe by itself. Only URLs made of
 * characters that mean nothing to sh or cmd inside double quotes are allowed.
 */

/** http(s), a plain DNS host, optional port, and an unreserved path/query. */
const SAFE_BROWSER_URL = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/?=%-]*)?$/;

/** Throws unless `url` is safe to place inside a quoted shell argument. */
export function assertSafeBrowserUrl(url: string): string {
	if (!SAFE_BROWSER_URL.test(url)) {
		throw new Error(
			`Refusing to open "${url}" in the browser: the URL contains characters that are not ` +
				`valid in a ServiceNow instance URL.`
		);
	}
	return url;
}

/** Whether an origin (scheme://host[:port]) is safe to open in a browser. */
export function isSafeBrowserOrigin(origin: string): boolean {
	return SAFE_BROWSER_URL.test(origin);
}

/**
 * `[file, args]` that open an http(s) URL in the default browser without a
 * shell, for `execFile`. The URL is one argv entry, so characters such as `&`
 * in a query string need no quoting; it must still parse as http(s).
 */
export function browserOpenArgs(url: string): [string, string[]] {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`Refusing to open "${url}" in the browser: it is not a valid URL.`);
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error(`Refusing to open "${url}" in the browser: only http(s) URLs are opened.`);
	}
	// On Windows, ShellExecute splices the URL into the browser's quoted
	// command template, so the host keeps the same rule as SAFE_BROWSER_URL.
	if (!/^[A-Za-z0-9.-]+$/.test(parsed.hostname)) {
		throw new Error(
			`Refusing to open "${url}" in the browser: the host contains characters that are not valid ` +
				`in a ServiceNow instance URL.`
		);
	}
	const href = parsed.toString();
	if (process.platform === "darwin") return ["open", [href]];
	if (process.platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", href]];
	return ["xdg-open", [href]];
}
