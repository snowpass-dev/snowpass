/**
 * executeBackgroundScript tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

vi.mock("undici", () => ({
	request: vi.fn()
}));

vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

vi.mock("../../utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true };
		}
		return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
	})
}));

import { request } from "undici";
import { createToolResponse } from "../../utils/toolHelpers.js";
import { executeBackgroundScriptTool, handleExecuteBackgroundScript } from "./executeBackgroundScript.js";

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
	setCookie: ["JSESSIONID=abc123; Path=/; HttpOnly"]
});

describe("executeBackgroundScript tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("executeBackgroundScriptTool definition", () => {
		it("should have the correct name", () => {
			expect(executeBackgroundScriptTool.name).toBe("execute_background_script");
		});

		it("should require the script parameter only", () => {
			expect(executeBackgroundScriptTool.inputSchema.required).toEqual(["script"]);
		});

		it("should expose optional scope, asUser and instanceUrl parameters", () => {
			const props = executeBackgroundScriptTool.inputSchema.properties as Record<string, unknown>;
			expect(props).toHaveProperty("scope");
			expect(props).toHaveProperty("asUser");
			expect(props).toHaveProperty("instanceUrl");
		});
	});

	describe("handleExecuteBackgroundScript", () => {
		it("defaults scope to 'global' and returns success output", async () => {
			(request as Mock)
				.mockResolvedValueOnce(WARMUP_RESPONSE)
				.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
				.mockResolvedValueOnce(
					createMockTextResponse({ text: "<PRE>*** Script: hi</PRE>" })
				);

			await handleExecuteBackgroundScript({ script: "gs.print('hi');" });

			const postCall = (request as Mock).mock.calls[2];
			expect(postCall[1].body).toContain("sys_scope=global");
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, output: "*** Script: hi" })
			);
		});

		it("passes through a custom scope", async () => {
			(request as Mock)
				.mockResolvedValueOnce(WARMUP_RESPONSE)
				.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
				.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>ok</PRE>" }));

			await handleExecuteBackgroundScript({
				script: "gs.print('x');",
				scope: "x_myapp_custom"
			});

			const postCall = (request as Mock).mock.calls[2];
			expect(postCall[1].body).toContain("sys_scope=x_myapp_custom");
		});

		it("returns an error response when execution fails", async () => {
			(request as Mock)
				.mockResolvedValueOnce(WARMUP_RESPONSE)
				.mockResolvedValueOnce(
					createMockTextResponse({ statusCode: 401, text: "unauthorized" })
				);

			await handleExecuteBackgroundScript({ script: "gs.print('x');" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("sys.scripts.do returned HTTP 401")
			);
		});

		it("wraps the script for impersonation when asUser is a sys_id", async () => {
			const sysId = "abc123def456abc123def456abc12345";
			(request as Mock)
				.mockResolvedValueOnce(WARMUP_RESPONSE)
				.mockResolvedValueOnce(createMockTextResponse({ text: CSRF_PAGE }))
				.mockResolvedValueOnce(createMockTextResponse({ text: "<PRE>*** Script: as user</PRE>" }));

			await handleExecuteBackgroundScript({
				script: "gs.getUserName();",
				asUser: sysId
			});

			const postCall = (request as Mock).mock.calls[2];
			const body = decodeURIComponent(postCall[1].body).replace(/\+/g, " ");
			expect(body).toContain(`gs.getSession().impersonate("${sysId}")`);
			expect(body).toContain("__mcp_prev_user__");
			expect(body).toContain("gs.getUserName();");
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("rejects impersonation with a non-global scope without any HTTP call", async () => {
			await handleExecuteBackgroundScript({
				script: "gs.print('x');",
				scope: "x_myapp_custom",
				asUser: "abel.tuter"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("requires scope=global")
			);
			expect(request).not.toHaveBeenCalled();
		});
	});
});
