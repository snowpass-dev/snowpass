/**
 * ServiceNow Background Script Execution Service
 *
 * Executes server-side scripts via sys.scripts.do — the same endpoint used by
 * the "Scripts - Background" module in the ServiceNow UI.
 *
 * Flow (all requests routed through withAuthRetry, same as every other
 * generic table/security/application tool):
 *   1. Session warm-up — a bare basic-auth request creates an "API session",
 *      which the platform refuses to reuse for UI processors such as
 *      sys.scripts.do (see AProcessor#shouldInvalidateAPISessionIfNotFromHttpAuthProcessor).
 *      A cheap REST round-trip first establishes the server-side session and
 *      yields the session cookies. This mirrors the official ServiceNow VS Code
 *      extension's BackgroundScriptRunner (authenticateUser → CSRF scrape → POST).
 *   2. GET sys.scripts.do (with those cookies) → extract CSRF token (sysparm_ck)
 *   3. POST the script with the CSRF token → ServiceNow evaluates it server-side
 *   4. Parse <PRE> blocks in the HTML response → gs.print()/gs.info() output
 */
import { request } from "undici";
import { withAuthRetry } from "../../auth/index.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { SNC_CONFIG } from "../../config/index.js";
import { getTableRecords } from "../table/index.js";

/** Result returned by executeBackgroundScript */
export interface BackgroundScriptResult {
	success: boolean;
	output: string;
	durationMs: number;
}

/** Matches a 32-character hexadecimal sys_id */
const SYS_ID_PATTERN = /^[0-9a-fA-F]{32}$/;

/**
 * A resolved impersonation target for background script execution.
 */
export interface ImpersonationTarget {
	sysId: string;
	label: string;
}

/**
 * Resolve an impersonation target to a sys_user sys_id.
 *
 * Accepts either a user_name (resolved via a Table API lookup) or a sys_id
 * (passed through untouched). We resolve usernames ourselves instead of
 * relying on the platform API's leniency because GlideImpersonate's documented
 * contract expects a sys_id.
 *
 * @param asUser - user_name or sys_id of the user to impersonate
 * @param instanceUrl - Optional origin URL for per-instance routing
 * @throws Error when the user cannot be found or the match is ambiguous
 */
export async function resolveImpersonationUser(
	asUser: string,
	instanceUrl?: string
): Promise<ImpersonationTarget> {
	const trimmed = asUser.trim();
	if (!trimmed) {
		throw new Error("Impersonation target must not be empty");
	}

	if (SYS_ID_PATTERN.test(trimmed)) {
		return { sysId: trimmed.toLowerCase(), label: trimmed };
	}

	const records = await getTableRecords(
		"sys_user",
		{
			sysparm_query: `user_name=${trimmed}`,
			sysparm_fields: "sys_id,user_name,name",
			sysparm_limit: "2"
		},
		false,
		instanceUrl
	);

	if (!Array.isArray(records) || records.length === 0) {
		throw new Error(
			`No active user found with user_name '${trimmed}' — verify the impersonation target exists on this instance`
		);
	}
	if (records.length > 1) {
		throw new Error(
			`Multiple users matched '${trimmed}' — pass the sys_id explicitly to disambiguate`
		);
	}

	const record = records[0] as Record<string, unknown>;
	return {
		sysId: String(record.sys_id),
		label: String(record.name || record.user_name || trimmed)
	};
}

/**
 * Wrap a script so it executes under the identity of the target user, then
 * always reverts back to the authenticated user.
 *
 * Mechanism (glide-canonical — mirrors com.glide.core testUserAdmin.js and the
 * IAR pre-upgrade fix script shipped in the platform):
 *   1. Pre-flight authorization check via GlideImpersonate().canImpersonate()
 *      so permission problems fail fast with an actionable message.
 *   2. Context switch via gs.getSession().impersonate(sysId) — the empirically
 *      reliable path inside sys.scripts.do (GlideImpersonate().impersonate()
 *      misreports isImpersonating() in non-interactive contexts).
 *   3. try/finally revert by re-impersonating the previous user — the platform
 *      does NOT auto-revert at end of transaction, and leaked impersonation
 *      would leave persistent sessions stuck as the target user.
 *
 * The user script runs inside the wrapper function, which also makes early
 * `return` statements legal and guarantees the finally-block revert.
 */
export function buildImpersonatedScript(script: string, target: ImpersonationTarget): string {
	const sysIdLiteral = JSON.stringify(target.sysId);
	const failMessageLiteral = JSON.stringify(
		`servicenow-mcp impersonation pre-flight failed: cannot impersonate ${target.label} (${target.sysId}). ` +
			`Requires admin credentials, or the 'impersonator' role for non-admin targets.`
	);

	return [
		"// ==== servicenow-mcp: impersonation wrapper ====",
		"(function () {",
		`\tvar __mcp_target__ = ${sysIdLiteral};`,
		"\tvar __mcp_can__ = true;",
		"\ttry { __mcp_can__ = new GlideImpersonate().canImpersonate(__mcp_target__); }",
		"\tcatch (e) { /* GlideImpersonate unavailable in this context; let session.impersonate enforce */ }",
		"\tif (!__mcp_can__) {",
		`\t\tthrow new Error(${failMessageLiteral});`,
		"\t}",
		"})();",
		"(function () {",
		"\tvar __mcp_prev_user__;",
		"\ttry {",
		`\t\t__mcp_prev_user__ = gs.getSession().impersonate(${sysIdLiteral});`,
		"\t\tgs.print('[servicenow-mcp] Executing as ' + gs.getUserName() + ' (impersonated)');",
		script,
		"\t} finally {",
		"\t\ttry { if (__mcp_prev_user__) gs.getSession().impersonate(__mcp_prev_user__); }",
		"\t\tcatch (__mcp_revert_err__) { gs.print('[servicenow-mcp] WARNING: failed to revert impersonation: ' + __mcp_revert_err__); }",
		"\t}",
		"})();"
	].join("\n");
}

/**
 * Extract the CSRF token (sysparm_ck) from the sys.scripts.do HTML page.
 */
function extractCsrfToken(html: string): string | null {
	const p1 = html.match(/name\s*=\s*["']sysparm_ck["'][^>]*value\s*=\s*["']([^"']+)["']/i);
	if (p1) return p1[1];

	const p2 = html.match(/value\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']sysparm_ck["']/i);
	if (p2) return p2[1];

	const p3 = html.match(/var\s+g_ck\s*=\s*["']([^"']+)["']/);
	if (p3) return p3[1];

	return null;
}

/**
 * Detect the sys.scripts.do index page — the answer an instance gives when it
 * did not process the script submission (for example when the POST carried an
 * unsupported Content-Type). The page holds the background-script form and a
 * directory listing of maintenance scripts, and parseScriptOutput would
 * happily read that listing as the script's own output.
 *
 * A processed submission answers with a short page holding only the <PRE>
 * output blocks, and gs.print() output is HTML-escaped there, so the markers
 * below are looked for outside those blocks: script output can never trigger
 * this check, even when it prints the banner text or raw markup.
 */
function isScriptsIndexPage(html: string): boolean {
	const pageWithoutOutput = html.replace(/<PRE[^>]*>[\s\S]*?<\/PRE>/gi, "");

	if (pageWithoutOutput.includes("These are maintenance scripts")) {
		return true;
	}
	// Locale-independent marker: the submission form itself.
	return (
		/<textarea[^>]+name\s*=\s*["']?script["']?/i.test(pageWithoutOutput) &&
		/name\s*=\s*["']?runscript["']?/i.test(pageWithoutOutput)
	);
}

/**
 * Parse the script output from the HTML response.
 * ServiceNow wraps gs.print() output inside <PRE> tags.
 */
function parseScriptOutput(html: string): string {
	const preBlocks: string[] = [];

	const preRegex = /<PRE[^>]*>([\s\S]*?)<\/PRE>/gi;
	let match;
	while ((match = preRegex.exec(html)) !== null) {
		const content = match[1]
			.replace(/<BR\s*\/?>/gi, "\n")
			.replace(/<[^>]+>/g, "")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&")
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.trim();

		if (content) {
			preBlocks.push(content);
		}
	}

	if (preBlocks.length > 0) {
		return preBlocks.join("\n");
	}

	return "(no output captured — use gs.print() to produce output)";
}

/**
 * Normalize undici's set-cookie header(s) into "name=value" cookie pairs.
 */
function collectCookies(setCookie: string | string[] | undefined): string[] {
	if (!setCookie) return [];

	const raw = Array.isArray(setCookie) ? setCookie : [setCookie];
	const cookies: string[] = [];
	for (const entry of raw) {
		for (const part of entry.split(/,(?=[^\s;]+?=)/)) {
			const pair = part.trim().split(";")[0];
			if (pair && pair.includes("=")) {
				cookies.push(pair);
			}
		}
	}
	return cookies;
}

/**
 * Establish a server-side web session via a cheap authenticated REST call and
 * return its cookies as a Cookie header value (or null when unavailable).
 *
 * Without this, instances reject basic-auth requests to UI processors
 * (sys.scripts.do answers HTTP 200 with an empty body) because basic auth
 * creates an API session that is invalidated for UI transactions.
 */
async function establishWebSession(
	baseUrl: string,
	authHeaders: Record<string, string>
): Promise<string | null> {
	try {
		const url = new URL("/api/now/table/sys_user", baseUrl);
		url.searchParams.set("sysparm_limit", "1");
		url.searchParams.set("sysparm_fields", "user_name");
		if (SNC_CONFIG.username) {
			url.searchParams.set("sysparm_query", `user_name=${SNC_CONFIG.username}`);
		}

		const resp = await request(url.toString(), {
			method: "GET",
			headers: { Accept: "application/json", ...authHeaders }
		});

		// Drain the body so the socket is freed regardless of status.
		await resp.body.dump().catch(() => {});

		const cookies = collectCookies(resp.headers["set-cookie"] as string | string[] | undefined);
		if (cookies.length > 0) {
			logger.debug("Web session established for sys.scripts.do", {
				statusCode: resp.statusCode,
				cookieCount: cookies.length
			});
			return cookies.join("; ");
		}

		logger.debug("Session warm-up returned no cookies", { statusCode: resp.statusCode });
		return null;
	} catch (error) {
		logger.warn("Session warm-up failed — continuing without cookies", {
			error: getErrorMessage(error)
		});
		return null;
	}
}

/**
 * Execute a background script on a ServiceNow instance.
 *
 * @param script - The server-side JavaScript to execute (GlideRecord, gs.print, etc.)
 * @param scope - Application scope to run in (default: "global")
 * @param instanceUrl - Optional instance to target; falls back to SNC_BASE_URL + configured auth
 * @returns Parsed output from the script execution
 */
export async function executeBackgroundScript(
	script: string,
	scope: string = "global",
	instanceUrl?: string,
	asUser?: string
): Promise<BackgroundScriptResult> {
	const startTime = Date.now();
	let finalScript = script;

	if (asUser && asUser.trim()) {
		if (scope !== "global") {
			const msg =
				"Impersonation requires scope=global — scoped applications block the impersonation APIs. " +
				"Re-run without asUser, or omit scope.";
			logger.error("Background script impersonation rejected", { scope });
			return { success: false, output: msg, durationMs: Date.now() - startTime };
		}

		try {
			const target = await resolveImpersonationUser(asUser, instanceUrl);
			finalScript = buildImpersonatedScript(script, target);
			logger.info("Background script will run impersonated", {
				targetSysId: target.sysId,
				targetLabel: target.label
			});
		} catch (error) {
			const msg = `Failed to prepare impersonation: ${getErrorMessage(error)}`;
			logger.error("Background script impersonation preparation failed", { error: msg });
			return { success: false, output: msg, durationMs: Date.now() - startTime };
		}
	}

	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const scriptsUrl = new URL("/sys.scripts.do", baseUrl).toString();

			// Step 0: establish a web session (skip when credentials already carry cookies,
			// e.g. the browser-auth path where InstanceContext provides them directly).
			let cookieHeader: string | undefined = authHeaders["Cookie"];
			if (!cookieHeader) {
				cookieHeader = (await establishWebSession(baseUrl, authHeaders)) ?? undefined;
			}

			const getResp = await request(scriptsUrl, {
				method: "GET",
				headers: {
					// The credential is identity only (Cookie / X-UserToken).
					// The explicit Accept below is what makes sys.scripts.do — a
					// UI processor — answer with the form instead of an API view.
					...authHeaders,
					Accept: "text/html",
					...(cookieHeader ? { Cookie: cookieHeader } : {})
				}
			});

			if (getResp.statusCode === 401) {
				await getResp.body.dump().catch(() => {});
				return getResp;
			}

			const getHtml = await getResp.body.text();
			if (getResp.statusCode >= 400) {
				throw new Error(`GET sys.scripts.do returned HTTP ${getResp.statusCode}`);
			}

			if (getHtml.trim().length === 0) {
				throw new Error(
					"sys.scripts.do returned an empty page — the instance did not accept these credentials for UI access. " +
						"Background scripts require a web session (admin role); verify the user credentials."
				);
			}

			const csrfToken = extractCsrfToken(getHtml) ?? "";
			if (!csrfToken) {
				logger.warn(
					"Could not extract CSRF token from sys.scripts.do — proceeding without it"
				);
			}

			return request(scriptsUrl, {
				method: "POST",
				headers: {
					// The form-encoded Content-Type and HTML Accept below are this
					// request's own content negotiation; an identity-only credential
					// cannot override them.
					...authHeaders,
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "text/html",
					...(cookieHeader ? { Cookie: cookieHeader } : {})
				},
				body: new URLSearchParams({
					sysparm_ck: csrfToken,
					script: finalScript,
					runscript: "Run script",
					record_for_rollback: "on",
					quota_managed_transaction: "on",
					sys_scope: scope
				}).toString()
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`sys.scripts.do returned HTTP ${response.statusCode}`);
		}

		const html = await response.body.text();
		if (isScriptsIndexPage(html)) {
			const msg =
				"sys.scripts.do returned the Scripts page instead of running the script — the submission was not " +
				"processed (CSRF token or request headers rejected). Re-authenticate the instance and retry; the " +
				"account needs the admin role.";
			logger.error("Background script was not executed", { scope });
			return { success: false, output: msg, durationMs: Date.now() - startTime };
		}
		const output = parseScriptOutput(html);

		logger.info("Background script executed", {
			scope,
			outputLength: output.length,
			durationMs: Date.now() - startTime
		});

		return { success: true, output, durationMs: Date.now() - startTime };
	} catch (error) {
		const msg = getErrorMessage(error);
		logger.error("Background script execution failed", { scope, error: msg });
		return { success: false, output: msg, durationMs: Date.now() - startTime };
	}
}
