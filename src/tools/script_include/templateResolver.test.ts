import { describe, it, expect } from "vitest";
import { resolveScriptIncludeTemplate } from "./templateResolver.js";

describe("resolveScriptIncludeTemplate", () => {
	it("should resolve basic_script template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("basic_script", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should resolve constants template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("constants", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should resolve ajax_processor template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("ajax_processor", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should resolve api_wrapper template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("api_wrapper", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should resolve override_util template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("override_util", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should resolve override_util_snc template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("override_util_snc", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should fall back to basicScript for unknown template and return string containing scriptName", () => {
		const result = resolveScriptIncludeTemplate("nonexistent", "MyScript");
		expect(result).toBeTruthy();
		expect(typeof result).toBe("string");
		expect(result).toContain("MyScript");
	});

	it("should return string type for all templates", () => {
		const templates = [
			"basic_script",
			"constants",
			"ajax_processor",
			"api_wrapper",
			"override_util",
			"override_util_snc",
			"nonexistent"
		];

		templates.forEach((template) => {
			const result = resolveScriptIncludeTemplate(template, "TestScript");
			expect(result).not.toBeNull();
			expect(result).not.toBeUndefined();
			expect(typeof result).toBe("string");
		});
	});
});
