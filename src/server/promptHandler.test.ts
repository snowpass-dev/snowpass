import { describe, it, expect, vi, beforeEach } from "vitest";

const { renderSpy, validateSpy } = vi.hoisted(() => ({
	renderSpy: vi.fn((args: Record<string, string | undefined>) => `rendered:${args.target ?? "default"}`),
	validateSpy: vi.fn((args: Record<string, string | undefined>) => {
		if (args.target === "refused") throw new Error("target refused");
	})
}));

vi.mock("../prompts/index.js", () => ({
	serviceNowPrompts: [
		{ name: "arb_doc", description: "ARB doc prompt", arguments: [] },
		{ name: "story_gen", description: "Story gen prompt", arguments: [] },
		{
			name: "rendered_prompt",
			description: "Prompt with a renderer",
			arguments: [{ name: "target", description: "Target", required: false }],
			messages: [{ role: "user", content: { type: "text", text: "base text" } }]
		}
	]
}));

vi.mock("../prompts/argumentValidators.js", () => ({
	promptArgumentValidators: new Map([["rendered_prompt", validateSpy]])
}));

vi.mock("../prompts/promptRenderers.js", () => ({
	promptRenderers: new Map([["rendered_prompt", renderSpy]])
}));

vi.mock("../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn() },
	getErrorMessage: vi.fn((e) => String(e))
}));

const handlers = new Map<any, Function>();
const mockServer = {
	setRequestHandler: vi.fn((schema, handler) => handlers.set(schema, handler))
};

describe("setupPromptHandlers", () => {
	beforeEach(async () => {
		handlers.clear();
		mockServer.setRequestHandler.mockClear();
		renderSpy.mockClear();
		validateSpy.mockClear();
		const { setupPromptHandlers } = await import("./promptHandler.js");
		setupPromptHandlers(mockServer);
	});

	it("registers exactly 2 handlers", () => {
		expect(mockServer.setRequestHandler).toHaveBeenCalledTimes(2);
	});

	it("list handler returns all prompts", async () => {
		const handler = handlers.get("prompts/list");
		expect(handler).toBeDefined();
		const result = await handler!({});
		expect(result.prompts.map((p: { name: string }) => p.name)).toEqual([
			"arb_doc",
			"story_gen",
			"rendered_prompt"
		]);
	});

	it("get handler returns the matching prompt by name", async () => {
		const handler = handlers.get("prompts/get");
		expect(handler).toBeDefined();
		const result = await handler!({ params: { name: "arb_doc" } });
		expect(result).toEqual({
			name: "arb_doc",
			description: "ARB doc prompt",
			arguments: []
		});
	});

	it("get handler returns a prompt without a renderer as the original object", async () => {
		const { serviceNowPrompts } = await import("../prompts/index.js");
		const handler = handlers.get("prompts/get");
		const result = await handler!({ params: { name: "story_gen", arguments: { target: "x" } } });
		expect(result).toBe(serviceNowPrompts[1]);
		expect(renderSpy).not.toHaveBeenCalled();
	});

	it("get handler returns rendered text for a prompt with a renderer", async () => {
		const { serviceNowPrompts } = await import("../prompts/index.js");
		const original = structuredClone(serviceNowPrompts[2]);
		const handler = handlers.get("prompts/get");
		const result = await handler!({
			params: { name: "rendered_prompt", arguments: { target: "dev" } }
		});
		expect(validateSpy).toHaveBeenCalledWith({ target: "dev" });
		expect(renderSpy).toHaveBeenCalledWith({ target: "dev" });
		expect(result).toEqual({
			...original,
			messages: [{ role: "user", content: { type: "text", text: "rendered:dev" } }]
		});
		// The catalog object is not mutated by rendering.
		expect(serviceNowPrompts[2]).toEqual(original);

		const bare = await handler!({ params: { name: "rendered_prompt" } });
		expect(renderSpy).toHaveBeenLastCalledWith({});
		expect(bare.messages[0].content.text).toBe("rendered:default");
	});

	it("get handler throws on refused arguments and never renders", async () => {
		const handler = handlers.get("prompts/get");
		await expect(
			handler!({ params: { name: "rendered_prompt", arguments: { target: "refused" } } })
		).rejects.toThrow("target refused");
		expect(validateSpy).toHaveBeenCalledTimes(1);
		expect(renderSpy).not.toHaveBeenCalled();
	});

	it("get handler throws when prompt not found", async () => {
		const handler = handlers.get("prompts/get");
		expect(handler).toBeDefined();
		await expect(
			handler!({ params: { name: "nonexistent" } })
		).rejects.toThrow('Prompt "nonexistent" not found');
	});
});
