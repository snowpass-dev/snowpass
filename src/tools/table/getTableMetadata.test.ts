/**
 * getTableMetadata tool unit tests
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
import { tableMetadataTool, handleGetTableMetadata } from "./getTableMetadata.js";

// Sample mock metadata
const mockMetadata = {
	columns: [
		{ name: "sys_id", label: "Sys ID", type: "GUID" },
		{ name: "number", label: "Number", type: "string" }
	],
	label: "Incident",
	name: "incident"
};

function createMockResponse(body: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("getTableMetadata tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableMetadataTool definition", () => {
		it("should have the correct name", () => {
			expect(tableMetadataTool.name).toBe("get_table_metadata");
		});

		it("should have a description", () => {
			expect(tableMetadataTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableMetadataTool.inputSchema.required).toContain("table");
		});
	});

	describe("handleGetTableMetadata", () => {
		it("should return metadata in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockMetadata })
			);

			const result = await handleGetTableMetadata({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON in text content", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockMetadata })
			);

			const result = await handleGetTableMetadata({ table: "incident" });

			expect(() => JSON.parse(result.content[0].text)).not.toThrow();
		});

		it("should call UI metadata API endpoint", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockMetadata })
			);

			await handleGetTableMetadata({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/ui/meta/incident");
		});

		it("should throw error when API fails", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: { json: vi.fn().mockResolvedValue({ error: "Not found" }) }
			});

			await expect(handleGetTableMetadata({ table: "nonexistent" })).rejects.toThrow();
		});
	});
});
