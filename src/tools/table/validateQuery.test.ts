/**
 * validateQuery tool unit tests
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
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

import { request } from "undici";
import { validateQueryEntry, validateQueryTool, handleValidateQuery } from "./validateQuery.js";

function payloadOf(result: { content: unknown[] }) {
	return JSON.parse((result.content[0] as { text: string }).text);
}

describe("validateQuery tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("validateQueryTool definition", () => {
		it("should have the correct name", () => {
			expect(validateQueryTool.name).toBe("validate_query");
		});

		it("should require the query", () => {
			expect(validateQueryTool.inputSchema.required).toContain("query");
		});

		it("should say that it never contacts the instance", () => {
			expect(validateQueryTool.description).toContain("never contacts");
		});

		it("should be a read-only tool grouped under none", () => {
			expect(validateQueryEntry.mutates).toBeUndefined();
			expect(validateQueryEntry.telemetry).toEqual({ kind: "none" });
		});
	});

	describe("handleValidateQuery", () => {
		it("should return an issue and a suggestion for a SQL-style query", async () => {
			const result = await handleValidateQuery({ query: "active=true AND priority=1" });
			const payload = payloadOf(result);

			expect(payload.valid).toBe(false);
			expect(payload.issues).toContainEqual(
				expect.objectContaining({ code: "sql_and", message: expect.any(String) })
			);
			expect(payload.suggestions.join(" ")).toContain("active=true^priority=1");
		});

		it("should accept a correctly encoded query", async () => {
			const result = await handleValidateQuery({ query: "active=true^priority=1" });

			expect(payloadOf(result)).toEqual({ valid: true, issues: [], suggestions: [] });
		});

		it("should not contact the instance", async () => {
			await handleValidateQuery({ query: "active=true AND priority=1" });

			expect(request).not.toHaveBeenCalled();
		});
	});
});
