import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("undici", () => ({
	request: vi.fn()
}));

vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "admin",
		auth: { type: "basic" }
	}
}));

vi.mock("../../auth/index.js", () => ({
	AuthService: {
		getInstance: vi.fn().mockReturnValue({
			getAuthHeaders: vi.fn().mockResolvedValue({ Authorization: "Basic dGVzdDp0ZXN0" })
		})
	},
	withAuthRetry: vi.fn(async (_instanceUrl: string | undefined, fn: any) =>
		fn({
			baseUrl: "https://test.service-now.com",
			authHeaders: { Authorization: "Basic dGVzdDp0ZXN0" }
		})
	)
}));

vi.mock("../table/index.js", () => ({
	getTableRecords: vi.fn()
}));

import { request } from "undici";
import { getTableRecords } from "../table/index.js";
import {
	executeBackgroundScript,
	buildImpersonatedScript,
	resolveImpersonationUser
} from "./backgroundScript.js";

function createMockTextResponse(options: {
	statusCode?: number;
	text: string;
	setCookie?: string[];
}) {
	const { statusCode = 200, text, setCookie } = options;
	return {
		statusCode,
		headers: setCookie ? { "set-cookie": setCookie } : {},
		body: {
			text: vi.fn().mockResolvedValue(text),
			dump: vi.fn().mockResolvedValue(undefined)
		}
	};
}

const CSRF_PAGE = `<html><input type="hidden" name="sysparm_ck" value="csrf-token-123"/></html>`;
const WARMUP_RESPONSE = createMockTextResponse({
	text: '{"result":[]}',
	setCookie: ["JSESSIONID=abc123; Path=/; HttpOnly", "glide_user_route=glide.xyz; Path=/"]
});

describe("executeBackgroundScript", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("warms up session, extracts CSRF token from GET, POSTs script with cookies, and parses <PRE> output", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(
				createMockTextResponse({ text: "<PRE>*** Script: Hello from MCP!</PRE>" })
			);

		const result = await executeBackgroundScript("gs.print('Hello from MCP!');");

		expect(result.success).toBe(true);
		expect(result.output).toBe("*** Script: Hello from MCP!");

		// Warm-up call hits a REST endpoint first
		const warmupCall = (request as Mock).mock.calls[0];
		expect(warmupCall[0]).toContain("/api/now/table/sys_user");

		// GET and POST carry the cookies captured from the warm-up
		const getCall = (request as Mock).mock.calls[1];
		expect(getCall[0]).toBe("https://test.service-now.com/sys.scripts.do");
		expect(getCall[1].headers.Cookie).toBe("JSESSIONID=abc123; glide_user_route=glide.xyz");

		const postCall = (request as Mock).mock.calls[2];
		expect(postCall[0]).toBe("https://test.service-now.com/sys.scripts.do");
		expect(postCall[1].method).toBe("POST");
		expect(postCall[1].body).toContain("sysparm_ck=csrf-token-123");
		expect(postCall[1].headers.Cookie).toBe("JSESSIONID=abc123; glide_user_route=glide.xyz");
	});

	it("skips the warm-up when credentials already carry a Cookie header", async () => {
		const { withAuthRetry } = await import("../../auth/index.js");
		(withAuthRetry as Mock).mockImplementationOnce(
			async (_instanceUrl: string | undefined, fn: any) =>
				fn({
					baseUrl: "https://test.service-now.com",
					authHeaders: { Cookie: "JSESSIONID=preexisting" }
				})
		);
		(request as Mock)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>ok</PRE>" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(true);
		expect((request as Mock).mock.calls[0][1].headers.Cookie).toBe("JSESSIONID=preexisting");
		expect((request as Mock).mock.calls[0][0]).toContain("/sys.scripts.do");
	});

	it("continues without cookies when the warm-up returns none", async () => {
		(request as Mock)
			.mockResolvedValueOnce(createMockTextResponse({ text: '{"result":[]}' }))
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>out</PRE>" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(true);
		const getCall = (request as Mock).mock.calls[1];
		expect(getCall[1].headers.Cookie).toBeUndefined();
	});

	it("does not fail execution when the warm-up request throws", async () => {
		(request as Mock)
			.mockRejectedValueOnce(new Error("network down"))
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>still works</PRE>" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(true);
		expect(result.output).toBe("still works");
	});

	it("returns failure output when sys.scripts.do returns an empty page (no web session)", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: "" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(false);
		expect(result.output).toContain("empty page");
	});

	it("returns failure output when no CSRF token is found and POST still succeeds", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: "<html>no token here</html>" }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>output</PRE>" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(true);
		const postCall = (request as Mock).mock.calls[2];
		expect(postCall[1].body).toContain("sysparm_ck=");
	});

	it("returns a placeholder message when no <PRE> output is present", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<html>no output</html>" }));

		const result = await executeBackgroundScript("var x = 1;");

		expect(result.success).toBe(true);
		expect(result.output).toBe("(no output captured — use gs.print() to produce output)");
	});

	it("returns failure when the GET request errors", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(
				createMockTextResponse({ statusCode: 500, text: "server error" })
			);

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(false);
		expect(result.output).toContain("GET sys.scripts.do returned HTTP 500");
	});

	it("returns failure when the POST request errors", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ statusCode: 403, text: "forbidden" }));

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(false);
		expect(result.output).toContain("sys.scripts.do returned HTTP 403");
	});

	it("keeps form and html headers when credentials carry JSON Accept/Content-Type", async () => {
		const { withAuthRetry } = await import("../../auth/index.js");
		(withAuthRetry as Mock).mockImplementationOnce(
			async (_instanceUrl: string | undefined, fn: any) =>
				fn({
					baseUrl: "https://test.service-now.com",
					authHeaders: {
						Accept: "application/json",
						"Content-Type": "application/json",
						Cookie: "JSESSIONID=abc",
						"X-UserToken": "tok"
					}
				})
		);
		(request as Mock)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>ok</PRE>" }));

		await executeBackgroundScript("gs.print('x');");

		const getHeaders = (request as Mock).mock.calls[0][1].headers;
		const postHeaders = (request as Mock).mock.calls[1][1].headers;
		expect(getHeaders.Accept).toBe("text/html");
		expect(getHeaders["X-UserToken"]).toBe("tok");
		expect(postHeaders.Accept).toBe("text/html");
		expect(postHeaders["Content-Type"]).toBe("application/x-www-form-urlencoded");
		expect(postHeaders.Cookie).toBe("JSESSIONID=abc");
		expect(postHeaders["X-UserToken"]).toBe("tok");
	});

	it("fails when the POST response is the Scripts page instead of script output", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(
				createMockTextResponse({
					text: "<html>These are maintenance scripts, running them could cause system disruption<PRE>system\n   [view] [run] upgrade.js</PRE></html>"
				})
			);

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(false);
		expect(result.output).toContain("instead of running the script");
	});

	it("detects the Scripts page from the submission form when the banner is localized", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(
				createMockTextResponse({
					text:
						'<html><form><textarea id="runscript" name="script" rows="25"></textarea>' +
						'<input name="runscript" type="submit" value="Ausführen"/></form>' +
						"<PRE>system\n   [view] [run] upgrade.js</PRE></html>"
				})
			);

		const result = await executeBackgroundScript("gs.print('x');");

		expect(result.success).toBe(false);
		expect(result.output).toContain("instead of running the script");
	});

	it("does not mistake script output for the Scripts page", async () => {
		// Real response shape: gs.print output is HTML-escaped inside <PRE>, and a
		// script is free to print the index page's banner text or markup.
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(
				createMockTextResponse({
					text:
						"<HTML><BODY><HR/><PRE>*** Script: &lt;textarea name=&quot;script&quot;&gt;" +
						"&lt;/textarea&gt; name=&quot;runscript&quot;<BR/>" +
						"*** Script: These are maintenance scripts<BR/></PRE><HR/></BODY></HTML>"
				})
			);

		const result = await executeBackgroundScript("gs.print('markers');");

		expect(result.success).toBe(true);
		expect(result.output).toContain("These are maintenance scripts");
		expect(result.output).toContain('<textarea name="script"></textarea>');
	});

	it("passes the requested scope through to the POST body", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>ok</PRE>" }));

		await executeBackgroundScript("gs.print('x');", "x_myapp_custom");

		const postCall = (request as Mock).mock.calls[2];
		expect(postCall[1].body).toContain("sys_scope=x_myapp_custom");
	});
});

describe("buildImpersonatedScript", () => {
	const TARGET = { sysId: "abc123def456abc123def456abc12345", label: "Abel Tuter" };

	it("embeds the pre-flight check, impersonation call, and try/finally revert", () => {
		const wrapped = buildImpersonatedScript("gs.print('work');", TARGET);

		expect(wrapped).toContain("new GlideImpersonate().canImpersonate");
		expect(wrapped).toContain(JSON.stringify(TARGET.sysId));
		expect(wrapped).toContain("gs.getSession().impersonate(");
		expect(wrapped).toContain("__mcp_prev_user__ = gs.getSession().impersonate");
		expect(wrapped).toMatch(/} finally \{[\s\S]*impersonate\(__mcp_prev_user__\)/);
		expect(wrapped).toContain("gs.print('work');");
		expect(wrapped).toContain("(function () {");
	});

	it("keeps the user script verbatim inside the wrapper", () => {
		const script = "var x = 1;\nif (x) { gs.print(x); }";
		const wrapped = buildImpersonatedScript(script, TARGET);

		expect(wrapped).toContain(script);
	});

	it("escapes quotes and newlines in the target label inside the error message", () => {
		const hostile = buildImpersonatedScript("gs.print('x');", {
			sysId: "abc123def456abc123def456abc12345",
			label: 'O\'Brien "the"\nAdmin'
		});

		expect(hostile).not.toMatch(/label.*\n.*Admin/);
		expect(() => new Function(hostile)).not.toThrow();
	});
});

describe("resolveImpersonationUser", () => {
	it("passes sys_ids through without an API call", async () => {
		const sysId = "ABC123DEF456ABC123DEF456ABC12345";

		const target = await resolveImpersonationUser(sysId);

		expect(target.sysId).toBe(sysId.toLowerCase());
		expect(target.label).toBe(sysId);
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("resolves a username via the sys_user Table API", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([
			{ sys_id: "11112222333344445555666677778888", user_name: "abel.tuter", name: "Abel Tuter" }
		]);

		const target = await resolveImpersonationUser("abel.tuter");

		expect(getTableRecords).toHaveBeenCalledWith(
			"sys_user",
			expect.objectContaining({
				sysparm_query: "user_name=abel.tuter",
				sysparm_fields: "sys_id,user_name,name"
			}),
			false,
			undefined
		);
		expect(target.sysId).toBe("11112222333344445555666677778888");
		expect(target.label).toBe("Abel Tuter");
	});

	it("throws when no user matches the username", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([]);

		await expect(resolveImpersonationUser("ghost.user")).rejects.toThrow(/No active user found/);
	});

	it("throws when multiple users match the username", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([
			{ sys_id: "1", user_name: "dup" },
			{ sys_id: "2", user_name: "dup" }
		]);

		await expect(resolveImpersonationUser("dup")).rejects.toThrow(/Multiple users matched/);
	});
});

describe("executeBackgroundScript with impersonation (asUser)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("rejects asUser combined with a non-global scope before any HTTP call", async () => {
		const result = await executeBackgroundScript("gs.print('x');", "x_myapp_custom", undefined, "abel.tuter");

		expect(result.success).toBe(false);
		expect(result.output).toContain("requires scope=global");
		expect(request).not.toHaveBeenCalled();
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("fails fast when the impersonation target cannot be resolved", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([]);

		const result = await executeBackgroundScript("gs.print('x');", "global", undefined, "ghost.user");

		expect(result.success).toBe(false);
		expect(result.output).toContain("Failed to prepare impersonation");
		expect(result.output).toContain("No active user found");
		expect(request).not.toHaveBeenCalled();
	});

	it("POSTs the wrapped script when impersonating by sys_id", async () => {
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(
				createMockTextResponse({ text: "<PRE>*** Script: Executing as ABEL</PRE>" })
			);

		const result = await executeBackgroundScript(
			"gs.getUserName();",
			"global",
			undefined,
			"ABC123DEF456ABC123DEF456ABC12345"
		);

		expect(result.success).toBe(true);

		const postCall = (request as Mock).mock.calls[2];
		const body = decodeURIComponent(postCall[1].body).replace(/\+/g, " ");
		expect(body).toContain("__mcp_prev_user__");
		expect(body).toContain(
			'gs.getSession().impersonate("abc123def456abc123def456abc12345")'
		);
		expect(body).toContain("gs.getUserName();");
		expect(body).toContain("} finally {");
	});

	it("resolves usernames before POSTing the wrapped script", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([
			{ sys_id: "11112222333344445555666677778888", user_name: "abel.tuter", name: "Abel Tuter" }
		]);
		(request as Mock)
			.mockResolvedValueOnce(WARMUP_RESPONSE)
			.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
			.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>done</PRE>" }));

		const result = await executeBackgroundScript("gs.print('x');", "global", undefined, "abel.tuter");

		expect(result.success).toBe(true);

		const postCall = (request as Mock).mock.calls[2];
		const body = decodeURIComponent(postCall[1].body).replace(/\+/g, " ");
		expect(body).toContain('__mcp_target__ = "11112222333344445555666677778888"');
		expect(body).toContain('gs.getSession().impersonate("11112222333344445555666677778888")');
	});
});
