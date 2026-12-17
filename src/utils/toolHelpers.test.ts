/**
 * toolHelpers utility unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock services
vi.mock("@services/index.js", () => ({
	getTableRecords: vi.fn()
}));

// Mock logger
vi.mock("@utils/logger.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Mock html-to-text
vi.mock("html-to-text", () => ({
	convert: vi.fn((html) => html.replace(/<[^>]*>/g, ""))
}));

// Import after mocks are set up
import { getTableRecords } from "@services/index.js";
import { logger } from "@utils/logger.js";
import { convert } from "html-to-text";
import { handleServiceNowError, createToolResponse, resolveHtmlData } from "./toolHelpers.js";
import { resolveScopeToSysId } from "./scopeResolver.js";

describe("toolHelpers", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("handleServiceNowError", () => {
		it("should return error response with correct structure", () => {
			const error = new Error("API timeout");
			const result = handleServiceNowError(error, "story", "acme");

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
			expect(result).toHaveProperty("isError", true);
		});

		it("should include error message in response", () => {
			const error = new Error("Connection refused");
			const result = handleServiceNowError(error, "defect", "support");

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.error).toBe("Connection refused");
			expect(parsed.success).toBe(false);
		});

		it("should include entity type and instance in message", () => {
			const error = new Error("Not found");
			const result = handleServiceNowError(error, "epic", "acme");

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.message).toContain("epic");
			expect(parsed.message).toContain("acme");
		});

		it("should handle non-Error objects", () => {
			const result = handleServiceNowError("string error", "task", "acme");

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.error).toBe("string error");
		});

		it("should log error with context", () => {
			const error = new Error("Test error");
			const context = { query: "active=true", table: "incident" };

			handleServiceNowError(error, "incident", "production", context);

			expect(logger.error).toHaveBeenCalledWith(
				"Failed to get incident from production",
				expect.objectContaining({
					error: "Test error",
					query: "active=true",
					table: "incident"
				})
			);
		});
	});

	describe("createToolResponse", () => {
		it("should create success response with object data", () => {
			const data = { sys_id: "123", name: "Test" };
			const result = createToolResponse(data);

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
			expect(result).not.toHaveProperty("isError");
		});

		it("should stringify object data to JSON", () => {
			const data = { count: 42, items: ["a", "b"] };
			const result = createToolResponse(data);

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed).toEqual(data);
		});

		it("should handle string data", () => {
			const result = createToolResponse("simple string");

			expect(result.content[0].text).toBe("simple string");
		});

		it("should handle number data", () => {
			const result = createToolResponse(42);

			expect(result.content[0].text).toBe("42");
		});

		it("should create error response when error provided", () => {
			const result = createToolResponse(null, "Something went wrong");

			expect(result.content[0].text).toContain("Error:");
			expect(result.content[0].text).toContain("Something went wrong");
			expect(result).toHaveProperty("isError", true);
		});

		it("should prioritize error over data", () => {
			const result = createToolResponse({ data: "ignored" }, "Error message");

			expect(result.content[0].text).toBe("Error: Error message");
			expect(result.isError).toBe(true);
		});

		it("should handle null data without error", () => {
			const result = createToolResponse(null);

			expect(result.content[0].text).toBe("null");
		});

		it("should handle array data", () => {
			const data = [{ id: 1 }, { id: 2 }];
			const result = createToolResponse(data);

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed).toEqual(data);
		});
	});

	describe("resolveScopeToSysId", () => {
		it("should return undefined for empty input", async () => {
			const result = await resolveScopeToSysId();
			expect(result).toBeUndefined();
		});

		it("should return undefined for undefined input", async () => {
			const result = await resolveScopeToSysId(undefined);
			expect(result).toBeUndefined();
		});

		it("should return undefined for empty string", async () => {
			const result = await resolveScopeToSysId("");
			expect(result).toBeUndefined();
		});

		it("should return sys_id directly if input is a valid sys_id", async () => {
			const sysId = "0123456789abcdef0123456789abcdef";
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: sysId, scope: "x_test", name: "Test App" }
			]);
			const result = await resolveScopeToSysId(sysId);

			expect(result).toBe(sysId);
		});

		it("should query by scope for technical scope ID", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "resolved_sys_id", scope: "x_snc_app", name: "My App" }
			]);

			const result = await resolveScopeToSysId("x_snc_app");

			expect(result).toBe("resolved_sys_id");
			expect(getTableRecords).toHaveBeenCalledWith(
				"sys_scope",
				expect.objectContaining({
					sysparm_query: "scope=x_snc_app"
				}),
				false,
				undefined
			);
		});

		it("should query by name for application name", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "app_sys_id", scope: "x_emp_ctr", name: "Employee Center" }
			]);

			const result = await resolveScopeToSysId("Employee Center");

			expect(result).toBe("app_sys_id");
			expect(getTableRecords).toHaveBeenCalledWith(
				"sys_scope",
				expect.objectContaining({
					sysparm_query: "name=Employee Center"
				}),
				false,
				undefined
			);
		});

		it("should return undefined when no scope found", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([]);

			const result = await resolveScopeToSysId("nonexistent_scope");

			expect(result).toBeUndefined();
		});

		it("should return undefined on API error", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce(new Error("API error"));

			const result = await resolveScopeToSysId("x_some_app");

			expect(result).toBeUndefined();
			expect(logger.error).toHaveBeenCalled();
		});

		it("should handle empty array response", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([]);

			const result = await resolveScopeToSysId("unknown");

			expect(result).toBeUndefined();
			expect(logger.warn).toHaveBeenCalled();
		});
	});

	describe("resolveHtmlData", () => {
		it("should return null for null input", () => {
			const result = resolveHtmlData(null);

			expect(result).toBeNull();
			expect(logger.warn).toHaveBeenCalled();
		});

		it("should return undefined for undefined input", () => {
			const result = resolveHtmlData(undefined);

			expect(result).toBeUndefined();
		});

		it("should return empty string for empty string input", () => {
			const result = resolveHtmlData("");

			expect(result).toBe("");
		});

		it("should convert HTML in description field", () => {
			const data = {
				description: "<p>This is <strong>bold</strong> text</p>",
				other_field: "unchanged"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalledWith(
				"<p>This is <strong>bold</strong> text</p>",
				expect.objectContaining({ wordwrap: false })
			);
			expect(result.other_field).toBe("unchanged");
		});

		it("should convert HTML in short_description field", () => {
			const data = {
				short_description: "<b>Important</b> notice"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalledWith(
				"<b>Important</b> notice",
				expect.any(Object)
			);
		});

		it("should convert HTML in acceptance_criteria field", () => {
			const data = {
				acceptance_criteria: "<ul><li>Item 1</li><li>Item 2</li></ul>"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalled();
		});

		it("should convert HTML in u_acceptance_criteria field", () => {
			const data = {
				u_acceptance_criteria: "<p>Custom field</p>"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalled();
		});

		it("should convert HTML in engineering_details field", () => {
			const data = {
				engineering_details: "<code>function test() {}</code>"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalled();
		});

		it("should convert HTML in u_engineering_details field", () => {
			const data = {
				u_engineering_details: "<pre>technical details</pre>"
			};

			const result = resolveHtmlData(data);

			expect(convert).toHaveBeenCalled();
		});

		it("should not modify non-rich-text fields", () => {
			const data = {
				sys_id: "abc123",
				number: "INC001",
				state: "1"
			};

			const result = resolveHtmlData(data);

			expect(result).toEqual(data);
			expect(convert).not.toHaveBeenCalled();
		});

		it("should skip empty rich text fields", () => {
			const data = {
				description: "",
				short_description: null
			};

			const result = resolveHtmlData(data);

			expect(convert).not.toHaveBeenCalled();
		});

		it("should handle multiple rich text fields", () => {
			const data = {
				description: "<p>Description</p>",
				short_description: "<b>Short</b>",
				acceptance_criteria: "<li>Criteria</li>"
			};

			resolveHtmlData(data);

			expect(convert).toHaveBeenCalledTimes(3);
		});

		it("should preserve original data object immutability", () => {
			const original = {
				description: "<p>Original</p>",
				other: "value"
			};
			const copy = { ...original };

			resolveHtmlData(original);

			// Original should still have HTML
			expect(original.description).toBe("<p>Original</p>");
		});
	});
});
