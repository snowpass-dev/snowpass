/**
 * Encoded query lint unit tests
 */
import { describe, it, expect } from "vitest";
import { validateQuery, parseConditions } from "./queryLint.js";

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

	it("rejects ORDERBYDESC written after the field", () => {
		const result = validateQuery("active=true^sys_created_onORDERBYDESC");
		expect(result.valid).toBe(false);
		expect(codes("active=true^sys_created_onORDERBYDESC")).toEqual(["orderby_suffix"]);
		expect(result.suggestions.join(" ")).toContain("active=true^ORDERBYDESCsys_created_on");
	});

	it("rejects a % inside an encoded LIKE", () => {
		const result = validateQuery("short_descriptionLIKE%email%");
		expect(result.valid).toBe(false);
		expect(result.suggestions.join(" ")).toContain("short_descriptionLIKEemail");
		expect(validateQuery("short_descriptionNOT LIKEDRYRUN-%").valid).toBe(false);
	});

	it("accepts bare LIKE and CONTAINS", () => {
		expect(validateQuery("short_descriptionLIKEemail^descriptionCONTAINSx").issues).toEqual([]);
	});

	it("warns, without invalidating, on ^NQ groups", () => {
		const result = validateQuery("active=true^NQpriority=1^state=2");
		expect(result.valid).toBe(true);
		expect(result.issues).toContainEqual(
			expect.objectContaining({ code: "nq_branch_scope", severity: "warning" })
		);
	});

	it("warns on an operator it does not recognise", () => {
		const result = validateQuery("priorityBOGUSOP1");
		expect(result.valid).toBe(true);
		expect(codes("priorityBOGUSOP1")).toEqual(["unknown_operator"]);
	});
});

describe("parseConditions", () => {
	it("splits fields, operators, values and ^NQ branches", () => {
		expect(
			parseConditions("active=true^ORpriority<=2^NQcaller_id.name STARTSWITHA^ORDERBYnumber")
		).toEqual([
			{ field: "active", operator: "=", value: "true", index: 0, branch: 0 },
			{ field: "priority", operator: "<=", value: "2", index: 12, branch: 0 },
			{ field: "caller_id.name", operator: "", value: " STARTSWITHA", index: 26, branch: 1 }
		]);
	});

	it("keeps escaped carets inside values", () => {
		expect(parseConditions("name=a^^b^active=true").map((c) => c.value)).toEqual(["a^^b", "true"]);
	});

	it("prefers the longest operator", () => {
		expect(parseConditions("stateNOT IN1,2^sys_class_nameINSTANCEOFtask").map((c) => c.operator)).toEqual([
			"NOT IN",
			"INSTANCEOF"
		]);
	});
});
