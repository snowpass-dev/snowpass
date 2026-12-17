/**
 * getTableRecordCount tool unit tests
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

// Spy on the service while keeping its real implementation, so the request
// built by the handler can be inspected.
vi.mock("../../services/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../services/index.js")>();
	return { ...actual, getTableRecordCount: vi.fn(actual.getTableRecordCount) };
});

// Import after mocks are set up
import { request } from "undici";
import { getTableRecordCount } from "../../services/index.js";
import { tableRecordCountTool, handleGetTableRecordCount } from "./getTableRecordCount.js";

function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("getTableRecordCount tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableRecordCountTool definition", () => {
		it("should have the correct name", () => {
			expect(tableRecordCountTool.name).toBe("get_table_record_count");
		});

		it("should have a description", () => {
			expect(tableRecordCountTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableRecordCountTool.inputSchema.required).toContain("table");
		});

		it("should advertise an optional encoded query", () => {
			const properties = tableRecordCountTool.inputSchema.properties as Record<
				string,
				{ type?: string }
			>;

			expect(properties.query?.type).toBe("string");
			expect(tableRecordCountTool.inputSchema.required).not.toContain("query");
		});
	});

	describe("handleGetTableRecordCount", () => {
		it("should return count in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "42" })
			);

			const result = await handleGetTableRecordCount({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return count as JSON", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "100" })
			);

			const result = await handleGetTableRecordCount({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed).toHaveProperty("count");
			expect(parsed.count).toBe(100);
		});

		it("should include count parameters in request", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "50" })
			);

			await handleGetTableRecordCount({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_count=true");
			expect(calledUrl).toContain("sysparm_limit=1");
		});

		it("should return 0 when count header is missing", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, {})
			);

			const result = await handleGetTableRecordCount({ table: "empty_table" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.count).toBe(0);
		});

		it("should pass an encoded query through as sysparm_query", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "7" })
			);

			const result = await handleGetTableRecordCount({
				table: "incident",
				query: "active=true^priority=1"
			});
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed).toEqual({ count: 7 });
			expect(getTableRecordCount).toHaveBeenCalledWith(
				"incident",
				{ sysparm_query: "active=true^priority=1" },
				undefined
			);
			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_query=active%3Dtrue%5Epriority%3D1");
		});

		it("should pass no params when the query is omitted", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "12" })
			);

			const result = await handleGetTableRecordCount({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed).toEqual({ count: 12 });
			expect(getTableRecordCount).toHaveBeenCalledWith("incident", undefined, undefined);
		});

		it("should work with different tables", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] }, 200, { "x-total-count": "1000" })
			);

			await handleGetTableRecordCount({ table: "sys_user" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_user");
		});
	});
});
