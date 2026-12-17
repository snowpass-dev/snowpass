/**
 * Encoded query lint unit tests
 */
import { describe, it, expect } from "vitest";
import { validateQuery } from "./queryLint.js";

function codes(query: string): string[] {
	return validateQuery(query).issues.map((issue) => issue.code);
}

describe("validateQuery", () => {
	it("rejects SQL-style AND and suggests the encoded separator", () => {
		const result = validateQuery("active=true AND priority=1");

		expect(result.valid).toBe(false);
		expect(codes("active=true AND priority=1")).toContain("sql_and");
		expect(result.suggestions.join(" ")).toContain("active=true^priority=1");
	});

	it("rejects SQL-style OR and suggests ^OR", () => {
		const result = validateQuery("active=true OR priority=1");

		expect(result.valid).toBe(false);
		expect(result.suggestions.join(" ")).toContain("active=true^ORpriority=1");
	});

	it("accepts a correctly encoded query", () => {
		expect(validateQuery("active=true^priority=1")).toEqual({
			valid: true,
			issues: [],
			suggestions: []
		});
	});

	it("suggests ORDERBY for SQL ORDER BY", () => {
		const result = validateQuery("active=true^ORDER BY sys_created_on");

		expect(result.valid).toBe(false);
		expect(codes("active=true^ORDER BY sys_created_on")).toContain("sql_order_by");
		expect(result.suggestions.join(" ")).toContain(
			"active=true^ORDERBYsys_created_on"
		);
	});

	it("suggests ORDERBYDESC for ORDER BY DESC", () => {
		const result = validateQuery("active=true^ORDER BY DESC sys_created_on");

		expect(result.suggestions.join(" ")).toContain(
			"active=true^ORDERBYDESCsys_created_on"
		);
	});

	it("rejects a trailing caret", () => {
		const result = validateQuery("active=true^");

		expect(result.valid).toBe(false);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: "trailing_operator" })
		);
	});

	it("rejects a leading caret", () => {
		const result = validateQuery("^active=true");

		expect(result.valid).toBe(false);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: "leading_operator" })
		);
	});

	it("accepts a balanced javascript clause", () => {
		expect(
			validateQuery("short_descriptionLIKEjavascript:gs.getUserDisplayName()")
		).toEqual({ valid: true, issues: [], suggestions: [] });
	});

	it("rejects unbalanced parentheses inside a javascript clause", () => {
		const result = validateQuery("short_descriptionLIKEjavascript:gs.getUserDisplayName(");

		expect(result.valid).toBe(false);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: "unbalanced_parentheses" })
		);
	});

	it("rejects whitespace around a separator", () => {
		const result = validateQuery("active=true^ priority=1");

		expect(result.valid).toBe(false);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: "clause_whitespace" })
		);
		expect(result.suggestions.join(" ")).toContain("active=true^priority=1");
	});
});
