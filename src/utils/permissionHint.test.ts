/**
 * permissionHint unit tests
 */
import { describe, it, expect } from "vitest";
import { withPermissionHint, isPermissionError, PERMISSION_GUIDE_URI } from "./permissionHint.js";

const err = (text: string) => ({ content: [{ type: "text", text }], isError: true });

describe("withPermissionHint", () => {
	it("recognises the platform's refusal wording", () => {
		expect(isPermissionError("ServiceNow API error: 403 - Insufficient rights to query records")).toBe(true);
		expect(isPermissionError("ACL Exception Insert Failed due to security constraints")).toBe(true);
		expect(isPermissionError("ServiceNow API error: 404 - No Record found")).toBe(false);
	});

	it("appends the checklist and guide pointer to a permission error", () => {
		const result = withPermissionHint(err("Error: ServiceNow API error: 403 - Forbidden"));
		const text = (result.content[0] as { text: string }).text;
		expect(text).toContain("snc_read_only");
		expect(text).toContain("sys_scope_privilege");
		expect(text).toContain(PERMISSION_GUIDE_URI);
	});

	it("leaves successes and unrelated errors alone", () => {
		const ok = { content: [{ type: "text", text: "403 rows" }] };
		expect(withPermissionHint(ok)).toBe(ok);
		const other = err("Error: timeout");
		expect(withPermissionHint(other)).toBe(other);
	});

	it("does not append twice", () => {
		const once = withPermissionHint(err("403"));
		expect(withPermissionHint(once)).toBe(once);
	});
});
