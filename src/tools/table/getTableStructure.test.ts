/**
 * getTableStructure tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { tableStructureTool, handleGetTableStructure } from "./getTableStructure.js";

// Sample mock structure
const mockTableStructure = [
	{
		name: "incident",
		label: "Incident",
		number_ref: "",
		access: "public",
		is_extendable: "true",
		sys_id: "table_sys_id_123"
	}
];

function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("getTableStructure tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableStructureTool definition", () => {
		it("should have the correct name", () => {
			expect(tableStructureTool.name).toBe("get_table_structure_from_data");
		});

		it("should have a description", () => {
			expect(tableStructureTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableStructureTool.inputSchema.required).toContain("table");
		});
	});

	describe("handleGetTableStructure", () => {
		it("should return structure in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockTableStructure })
			);

			const result = await handleGetTableStructure({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON with metadata", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockTableStructure })
			);

			const result = await handleGetTableStructure({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed).toHaveProperty("table", "incident");
			expect(parsed).toHaveProperty("count");
			expect(parsed).toHaveProperty("timestamp");
			expect(parsed).toHaveProperty("data");
		});

		it("should query sys_db_object table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockTableStructure })
			);

			await handleGetTableStructure({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_db_object");
			expect(calledUrl).toContain("sysparm_query=name%3Dincident");
		});

		it("should include structuredContent in response", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockTableStructure })
			);

			const result = await handleGetTableStructure({ table: "incident" });

			expect(result).toHaveProperty("structuredContent");
		});

		it("should handle array and non-array responses", async () => {
			// Test with single object response
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockTableStructure[0] })
			);

			const result = await handleGetTableStructure({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(Array.isArray(parsed.data)).toBe(true);
		});
	});
});
