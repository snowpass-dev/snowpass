/**
 * MCP prompts index unit tests
 */
import { describe, it, expect } from "vitest";
import { serviceNowPrompts, getAllMcpPrompts, getMcpPrompt } from "./index.js";

describe("prompts index", () => {
	it("should expose the table relationship, story and session timeout prompts in order", () => {
		expect(serviceNowPrompts.map((p) => p.name)).toEqual([
			"arb_doc_generator",
			"story_generator",
			"session_timeout_one_day"
		]);
	});

	it("getAllMcpPrompts should return the full prompt list", () => {
		expect(getAllMcpPrompts()).toBe(serviceNowPrompts);
	});

	it("getMcpPrompt should find a prompt by name", () => {
		const found = getMcpPrompt("story_generator");
		expect(found).toBeDefined();
		expect(found?.description).toContain("rm_story");
		expect(getMcpPrompt("arb_doc_generator")?._meta.model).toBe("default");
	});

	it("getMcpPrompt should return undefined for unknown names", () => {
		expect(getMcpPrompt("does_not_exist")).toBeUndefined();
	});

	it.each([
		["arb_doc_generator", [["table_names", false]]],
		["story_generator", [["story_description", false]]],
		[
			"session_timeout_one_day",
			[
				["instance_url", false],
				["target_minutes", false],
				["apply", false]
			]
		]
	] as Array<[string, Array<[string, boolean]>]>)(
		"%s advertises spec arguments and keeps model/examples under _meta",
		(name, expected) => {
			const prompt = getMcpPrompt(name);
			expect(prompt).toBeDefined();
			expect(prompt).not.toHaveProperty("parameters");
			expect(prompt).not.toHaveProperty("model");
			expect(prompt).not.toHaveProperty("examples");
			expect(Array.isArray(prompt?.arguments)).toBe(true);
			expect(prompt?.arguments.map((arg) => [arg.name, arg.required])).toEqual(expected);
			for (const arg of prompt?.arguments ?? []) {
				// PromptArgumentSchema allows only name, description and required.
				expect(Object.keys(arg).sort()).toEqual(["description", "name", "required"]);
				expect(arg.description).toMatch(/Type: /);
			}
			expect(prompt?._meta.model).toBe("default");
			expect(prompt?._meta.examples.length).toBeGreaterThan(0);
			for (const example of prompt?._meta.examples ?? []) {
				expect(example).toHaveProperty("arguments");
				expect(example).not.toHaveProperty("parameters");
			}
		}
	);

	it("states the session timeout defaults in the argument descriptions", () => {
		const args = getMcpPrompt("session_timeout_one_day")?.arguments ?? [];
		expect(args.find((arg) => arg.name === "target_minutes")?.description).toContain("1440");
		expect(args.find((arg) => arg.name === "apply")?.description).toContain("false (default)");
	});
});
