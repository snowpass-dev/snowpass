/**
 * getTableData tool unit tests
 *
 * Seams under test:
 * - tool-handler seam: inputs -> outputs/metadata
 * - mock-instance HTTP seam: wire-level query params (sysparm_limit,
 *   sysparm_offset, ORDERBY/ORDERBYDESC) and deterministic paging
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
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { tableDataTool, handleGetTableData } from "./getTableData.js";

// Sample mock data
const mockIncidentData = [
	{
		sys_id: "1234567890abcdef",
		number: "INC0010001",
		short_description: "Test incident 1",
		state: "1",
		priority: "3"
	},
	{
		sys_id: "abcdef1234567890",
		number: "INC0010002",
		short_description: "Test incident 2",
		state: "2",
		priority: "2"
	}
];

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = { result: [] }, headers = {} } = options;
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

/**
 * A mock ServiceNow instance that honors the pagination/ordering wire params:
 * sysparm_limit, sysparm_offset and ORDERBY/ORDERBYDESC in the query.
 */
function mockInstance(dataset: Array<Record<string, unknown>>) {
	return async (url: string) => {
		const parsed = new URL(url);
		const query = parsed.searchParams.get("sysparm_query") ?? "";

		let rows = [...dataset];

		const descMatch = /ORDERBYDESC([A-Za-z0-9_]+)/.exec(query);
		const ascMatch = descMatch ? null : /ORDERBY([A-Za-z0-9_]+)/.exec(query);
		if (descMatch) {
			const field = descMatch[1];
			rows.sort((a, b) => String(b[field]).localeCompare(String(a[field])));
		} else if (ascMatch) {
			const field = ascMatch[1];
			rows.sort((a, b) => String(a[field]).localeCompare(String(b[field])));
		}

		const limit = Number(parsed.searchParams.get("sysparm_limit") ?? "10");
		const offset = Number(parsed.searchParams.get("sysparm_offset") ?? "0");
		rows = rows.slice(offset, offset + limit);

		return createMockResponse({ body: { result: rows } });
	};
}

function makeIncidents(count: number) {
	return Array.from({ length: count }, (_, i) => ({
		sys_id: `sys${String(i).padStart(4, "0")}`,
		number: `INC${String(1000 + i)}`,
		short_description: `Incident ${i}`
	}));
}

async function callAndGetPayload(
	args: Parameters<typeof handleGetTableData>[0]
): Promise<{ records: Array<Record<string, any>>; meta: Record<string, any> }> {
	const result = await handleGetTableData(args);
	return JSON.parse(result.content[0].text);
}

describe("getTableData tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableDataTool definition", () => {
		it("should have the correct name", () => {
			expect(tableDataTool.name).toBe("get_table_data");
		});

		it("should have a description", () => {
			expect(tableDataTool.description).toBeDefined();
			expect(typeof tableDataTool.description).toBe("string");
		});

		it("should have correct input schema", () => {
			expect(tableDataTool.inputSchema).toBeDefined();
			expect(tableDataTool.inputSchema.type).toBe("object");
			expect(tableDataTool.inputSchema.properties).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableDataTool.inputSchema.required).toContain("table");
		});

		it("should have table property defined", () => {
			const props = tableDataTool.inputSchema.properties as Record<string, unknown>;
			expect(props.table).toBeDefined();
		});

		it("should have limit property with the canonical default of 20", () => {
			const props = tableDataTool.inputSchema.properties as Record<
				string,
				{ type?: string; default?: number }
			>;
			expect(props.limit).toBeDefined();
			expect(props.limit.default).toBe(20);
		});

		it("should have query property defined", () => {
			const props = tableDataTool.inputSchema.properties as Record<string, unknown>;
			expect(props.query).toBeDefined();
		});

		it("should expose the canonical pagination and ordering inputs", () => {
			const props = tableDataTool.inputSchema.properties as Record<
				string,
				{ type?: string; default?: number; enum?: string[] }
			>;
			expect(props.offset).toBeDefined();
			expect(props.offset.default).toBe(0);
			expect(props.order_by).toBeDefined();
			expect(props.order_dir).toBeDefined();
			expect(props.order_dir.enum).toEqual(["asc", "desc"]);
			expect(props.fields).toBeDefined();
		});
	});

	describe("handleGetTableData", () => {
		it("normalizes a malformed fields list the same way get_table_record does", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await callAndGetPayload({ table: "incident", fields: " number, ,state,, " });

			const calledUrl = new URL((request as Mock).mock.calls[0][0]);
			expect(calledUrl.searchParams.get("sysparm_fields")).toBe("number,state");
		});

		it("should return table data in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const result = await handleGetTableData({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(Array.isArray(result.content)).toBe(true);
			expect(result.content.length).toBe(1);
			expect(result.content[0]).toHaveProperty("type", "text");
			expect(result.content[0]).toHaveProperty("text");
		});

		it("should return valid JSON in text content", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const result = await handleGetTableData({ table: "incident" });

			const textContent = result.content[0].text;
			expect(() => JSON.parse(textContent)).not.toThrow();
		});

		it("should respect limit parameter", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData.slice(0, 1) }
				})
			);

			await handleGetTableData({ table: "incident", limit: 1 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=1");
		});

		it("should use default limit of 20 when not specified", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=20");
			expect(calledUrl).toContain("sysparm_offset=0");
		});

		it("should apply query parameter when provided", async () => {
			(request as Mock).mockResolvedValue(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({ table: "incident", query: "state=1" });

			// The schema lookup (ui/meta) runs first; find the table call.
			const calledUrl = (request as Mock).mock.calls
				.map((call) => String(call[0]))
				.find((url) => url.includes("/api/now/table/incident"));
			expect(calledUrl).toContain("sysparm_query=state%3D1");
		});

		it("should not include query parameter when not provided", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			// Only the sys_id tiebreaker is sent when no filter is given.
			expect(calledUrl).toContain("sysparm_query=ORDERBYsys_id&");
		});

		it("should send sysparm_offset on the wire", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({ table: "incident", offset: 20, limit: 10 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_offset=20");
			expect(calledUrl).toContain("sysparm_limit=10");
		});

		it("should map order_by/order_dir desc to ORDERBYDESC in the query", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({
				table: "incident",
				query: "state=1",
				order_by: "sys_updated_on",
				order_dir: "desc"
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("state%3D1%5EORDERBYDESCsys_updated_on");
		});

		it("should map order_by without a direction to ORDERBY in the query", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await handleGetTableData({ table: "incident", order_by: "number" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_query=ORDERBYnumber");
		});

		it("should clamp limit above 100 and report a note instead of erroring", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const { meta } = await callAndGetPayload({ table: "incident", limit: 500 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=100");
			expect(meta.limit).toBe(100);
			expect(meta.notes).toHaveLength(1);
			expect(meta.notes[0]).toContain("500");
			expect(meta.notes[0]).toContain("100");
		});

		it("should not issue a second query for a total count", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const { meta } = await callAndGetPayload({ table: "incident", limit: 2 });

			expect(request).toHaveBeenCalledTimes(1);
			expect(meta.total).toBeUndefined();
		});

		it("should return pagination metadata for a full page", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const { records, meta } = await callAndGetPayload({
				table: "incident",
				limit: 2,
				offset: 40
			});

			expect(records).toHaveLength(2);
			expect(meta).toEqual({
				returned: 2,
				offset: 40,
				limit: 2,
				hasMore: true,
				nextOffset: 42
			});
		});

		it("should end pagination on a short page", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData.slice(0, 1) }
				})
			);

			const { meta } = await callAndGetPayload({ table: "incident", limit: 2 });

			expect(meta.hasMore).toBe(false);
			expect(meta.nextOffset).toBeNull();
		});

		it("should page deterministically with no gaps or overlaps", async () => {
			const dataset = makeIncidents(5);
			(request as Mock).mockImplementation(mockInstance(dataset));

			const seen: string[] = [];
			let offset = 0;
			let hasMore = true;
			let iterations = 0;

			while (hasMore && iterations < 10) {
				iterations += 1;
				const { records, meta } = await callAndGetPayload({
					table: "incident",
					query: "active=true",
					order_by: "number",
					limit: 2,
					offset
				});

				expect(records.length).toBeLessThanOrEqual(2);
				seen.push(...records.map((record) => record.sys_id as string));

				hasMore = meta.hasMore;
				if (hasMore) {
					expect(meta.nextOffset).toBe(offset + records.length);
					offset = meta.nextOffset as number;
				}
			}

			expect(seen).toEqual(dataset.map((record) => record.sys_id));
			expect(new Set(seen).size).toBe(dataset.length);
		});

		it("should sort descending on the wire", async () => {
			const dataset = makeIncidents(5);
			(request as Mock).mockImplementation(mockInstance(dataset));

			const { records } = await callAndGetPayload({
				table: "incident",
				order_by: "number",
				order_dir: "desc",
				limit: 3
			});

			expect(records.map((record) => record.number)).toEqual([
				"INC1004",
				"INC1003",
				"INC1002"
			]);
		});

		it("should return the first records plus a re-query hint when the response is oversized", async () => {
			const dataset = Array.from({ length: 80 }, (_, i) => ({
				sys_id: `sys${i}`,
				number: `INC${1000 + i}`,
				payload: "x".repeat(500)
			}));
			(request as Mock).mockImplementation(mockInstance(dataset));

			const result = await handleGetTableData({ table: "incident", limit: 100 });
			const text = result.content[0].text;
			const { records, meta } = JSON.parse(text);

			expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(30 * 1024);
			expect(records.length).toBeGreaterThan(0);
			expect(records.length).toBeLessThan(80);
			expect(records[0].sys_id).toBe("sys0");

			expect(meta.returned).toBe(records.length);
			expect(meta.hasMore).toBe(true);
			expect(meta.nextOffset).toBe(records.length);

			const hint = meta.notes.find((note: string) => note.includes("fields"));
			expect(hint).toBeDefined();
			expect(hint).toContain("limit");
		});

		it("should throw error when API returns error", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 404,
					body: { error: { message: "Table not found" } }
				})
			);

			await expect(handleGetTableData({ table: "error_table" })).rejects.toThrow();
		});

		it("should handle empty result set", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [] }
				})
			);

			const { records, meta } = await callAndGetPayload({ table: "empty_table" });

			expect(records).toEqual([]);
			expect(meta.returned).toBe(0);
			expect(meta.hasMore).toBe(false);
			expect(meta.nextOffset).toBeNull();
		});

		it("should return formatted JSON with indentation", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const result = await handleGetTableData({ table: "incident" });

			const text = result.content[0].text;
			// Check for newlines indicating formatted JSON
			expect(text).toContain("\n");
		});
	});
});
