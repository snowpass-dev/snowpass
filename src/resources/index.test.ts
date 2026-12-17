/**
 * MCP resources index unit tests
 */
import { describe, it, expect } from "vitest";
import { serviceNowResources, getAllMcpResources, getMcpResource } from "./index.js";

describe("resources index", () => {
	it("should expose the table relationship and story prompt resources in order", () => {
		expect(serviceNowResources.map((r) => r.uri)).toEqual([
			"prompt://servicenow-mcp/arb/doc_generator",
			"prompt://servicenow-mcp/story/story_generator"
		]);
	});

	it("getAllMcpResources should return the full resource list", () => {
		expect(getAllMcpResources()).toBe(serviceNowResources);
	});

	it("getMcpResource should find a resource by uri", () => {
		const found = getMcpResource("prompt://servicenow-mcp/arb/doc_generator");
		expect(found).toBeDefined();
		expect(found?.name).toBe("Table Relationship Diagram Generator");
		expect(found?.mimeType).toBe("text/plain");
	});

	it("getMcpResource should return undefined for unknown uris", () => {
		expect(getMcpResource("prompt://servicenow-mcp/nope")).toBeUndefined();
	});

	it("each resource getContent should return its non-empty prompt text", async () => {
		for (const resource of serviceNowResources) {
			const content = await resource.getContent();
			expect(typeof content).toBe("string");
			expect(content.length).toBeGreaterThan(0);
		}
	});
});
