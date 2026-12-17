import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../resources/index.js", () => ({
	serviceNowResources: [
		{
			uri: "servicenow://prompts/arb",
			name: "ARB Prompts",
			mimeType: "text/plain",
			getContent: vi.fn().mockResolvedValue("arb content")
		},
		{
			uri: "servicenow://prompts/story",
			name: "Story Prompts",
			mimeType: "text/plain",
			getContent: vi.fn().mockResolvedValue("story content")
		}
	]
}));

vi.mock("../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn() },
	getErrorMessage: vi.fn((e) => String(e))
}));

const handlers = new Map<any, Function>();
const mockServer = {
	setRequestHandler: vi.fn((schema, handler) => handlers.set(schema, handler))
};

describe("setupResourceHandlers", () => {
	beforeEach(async () => {
		handlers.clear();
		mockServer.setRequestHandler.mockClear();
		const { setupResourceHandlers } = await import("./resourceHandler.js");
		setupResourceHandlers(mockServer);
	});

	it("registers exactly 2 handlers", () => {
		expect(mockServer.setRequestHandler).toHaveBeenCalledTimes(2);
	});

	it("list handler returns all resources", async () => {
		const handler = handlers.get("resources/list");
		expect(handler).toBeDefined();
		const result = await handler!({});
		expect(result).toEqual({
			resources: [
				{
					uri: "servicenow://prompts/arb",
					name: "ARB Prompts",
					mimeType: "text/plain",
					getContent: expect.any(Function)
				},
				{
					uri: "servicenow://prompts/story",
					name: "Story Prompts",
					mimeType: "text/plain",
					getContent: expect.any(Function)
				}
			]
		});
	});

	it("read handler returns content for known URI with correct shape", async () => {
		const handler = handlers.get("resources/read");
		expect(handler).toBeDefined();
		const result = await handler!({
			params: { uri: "servicenow://prompts/arb" }
		});
		expect(result).toEqual({
			contents: [
				{
					uri: "servicenow://prompts/arb",
					mimeType: "text/plain",
					text: "arb content"
				}
			]
		});
	});

	it("read handler throws when URI not found", async () => {
		const handler = handlers.get("resources/read");
		expect(handler).toBeDefined();
		await expect(
			handler!({ params: { uri: "servicenow://prompts/unknown" } })
		).rejects.toThrow('Resource "servicenow://prompts/unknown" not found');
	});

	it("read handler throws when getContent returns null", async () => {
		// Import the mocked resources module to override getContent for this test
		const { serviceNowResources } = await import("../resources/index.js");
		const resource = serviceNowResources[0] as any;
		const original = resource.getContent;
		resource.getContent = vi.fn().mockResolvedValue(null);

		const handler = handlers.get("resources/read");
		expect(handler).toBeDefined();
		await expect(
			handler!({ params: { uri: "servicenow://prompts/arb" } })
		).rejects.toThrow();

		resource.getContent = original;
	});
});
