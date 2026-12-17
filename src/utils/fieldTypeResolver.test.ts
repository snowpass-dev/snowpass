import { describe, it, expect } from "vitest";
import {
	resolveFieldType,
	validateFieldDefinition,
	getDefaultMaxLength,
	validateTableName,
	validateFieldName
} from "./fieldTypeResolver.js";

describe("fieldTypeResolver", () => {
	describe("resolveFieldType", () => {
		it("maps text to string", () => {
			expect(resolveFieldType("text")).toBe("string");
		});

		it("maps int to integer", () => {
			expect(resolveFieldType("int")).toBe("integer");
		});

		it("maps bool to boolean", () => {
			expect(resolveFieldType("bool")).toBe("boolean");
		});

		it("maps date to glide_date", () => {
			expect(resolveFieldType("date")).toBe("glide_date");
		});

		it("maps datetime to glide_date_time", () => {
			expect(resolveFieldType("datetime")).toBe("glide_date_time");
		});

		it("maps timestamp to glide_date_time", () => {
			expect(resolveFieldType("timestamp")).toBe("glide_date_time");
		});

		it("maps phone to ph_number", () => {
			expect(resolveFieldType("phone")).toBe("ph_number");
		});

		it("returns email unchanged", () => {
			expect(resolveFieldType("email")).toBe("email");
		});

		it("returns url unchanged", () => {
			expect(resolveFieldType("url")).toBe("url");
		});

		it("returns script unchanged", () => {
			expect(resolveFieldType("script")).toBe("script");
		});

		it("passes through unknown type unchanged", () => {
			expect(resolveFieldType("sys_glide_object_name")).toBe(
				"sys_glide_object_name"
			);
		});

		it("handles case-insensitive: TEXT to string", () => {
			expect(resolveFieldType("TEXT")).toBe("string");
		});

		it("handles case-insensitive: Boolean to boolean", () => {
			expect(resolveFieldType("Boolean")).toBe("boolean");
		});

		it("trims whitespace: '  text  ' to string", () => {
			expect(resolveFieldType("  text  ")).toBe("string");
		});
	});

	describe("validateFieldDefinition", () => {
		it("reference without .reference fails", () => {
			const result = validateFieldDefinition("reference", {});
			expect(result.isValid).toBe(false);
			expect(result.error).toContain("reference");
		});

		it("reference with .reference succeeds", () => {
			const result = validateFieldDefinition("reference", {
				reference: "sys_user"
			});
			expect(result.isValid).toBe(true);
			expect(result.error).toBeUndefined();
		});

		it("string type without reference succeeds", () => {
			const result = validateFieldDefinition("string", {});
			expect(result.isValid).toBe(true);
		});

		it("integer type with any fieldDef succeeds", () => {
			const result = validateFieldDefinition("integer", { foo: "bar" });
			expect(result.isValid).toBe(true);
		});
	});

	describe("getDefaultMaxLength", () => {
		it("returns 40 for string", () => {
			expect(getDefaultMaxLength("string")).toBe(40);
		});

		it("returns 100 for email", () => {
			expect(getDefaultMaxLength("email")).toBe(100);
		});

		it("returns 1024 for url", () => {
			expect(getDefaultMaxLength("url")).toBe(1024);
		});

		it("returns 40 for ph_number", () => {
			expect(getDefaultMaxLength("ph_number")).toBe(40);
		});

		it("returns undefined for integer", () => {
			expect(getDefaultMaxLength("integer")).toBeUndefined();
		});

		it("returns undefined for boolean", () => {
			expect(getDefaultMaxLength("boolean")).toBeUndefined();
		});
	});

	describe("validateTableName", () => {
		it("rejects empty string", () => {
			const result = validateTableName("");
			expect(result.isValid).toBe(false);
			expect(result.error).toContain("empty");
		});

		it("rejects whitespace-only string", () => {
			const result = validateTableName("   ");
			expect(result.isValid).toBe(false);
			expect(result.error).toContain("empty");
		});

		it("rejects name longer than 80 characters", () => {
			const name = "a".repeat(81);
			const result = validateTableName(name);
			expect(result.isValid).toBe(false);
			expect(result.error).toContain("80");
		});

		it("rejects names with uppercase letters", () => {
			const result = validateTableName("Incident");
			expect(result.isValid).toBe(false);
		});

		it("rejects names starting with digit", () => {
			const result = validateTableName("1incident");
			expect(result.isValid).toBe(false);
		});

		it("accepts valid name: incident", () => {
			const result = validateTableName("incident");
			expect(result.isValid).toBe(true);
			expect(result.error).toBeUndefined();
		});

		it("accepts valid name: u_custom_table", () => {
			const result = validateTableName("u_custom_table");
			expect(result.isValid).toBe(true);
		});

		it("accepts valid name starting with underscore: _my_table", () => {
			const result = validateTableName("_my_table");
			expect(result.isValid).toBe(true);
		});

		it("rejects names with hyphens", () => {
			const result = validateTableName("my-table");
			expect(result.isValid).toBe(false);
		});
	});

	describe("validateFieldName", () => {
		it("rejects empty string", () => {
			const result = validateFieldName("");
			expect(result.isValid).toBe(false);
			expect(result.error).toContain("empty");
		});

		it("accepts valid name: u_my_field", () => {
			const result = validateFieldName("u_my_field");
			expect(result.isValid).toBe(true);
		});

		it("rejects names with uppercase letters", () => {
			const result = validateFieldName("MyField");
			expect(result.isValid).toBe(false);
		});
	});
});
