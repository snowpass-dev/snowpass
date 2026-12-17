/**
 * Service portal pagination wire tests
 * Tests both get_sp_pages and get_sp_widgets
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the utils barrel — provides logger/getErrorMessage for services.
vi.mock("../../utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	getErrorMessage: vi.fn((e) => String(e))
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
import { handleGetSpPages } from "./getSpPages.js";
import { handleGetSpWidgets } from "./getSpWidgets.js";

// Sample mock data
const mockSpPages = [
	{ sys_id: "p1", id: "index", title: "Home", short_description: "Home page", category: "" },
	{ sys_id: "p2", id: "kb_home", title: "Knowledge", short_description: "KB", category: "kb" }
];

const mockSpWidgets = [
	{ sys_id: "w1", name: "Cool Clock", id: "widget-cool-clock", description: "A clock", category: "Time" },
	{ sys_id: "w2", name: "Simple List", id: "widget-simple-list", description: "A list", category: "Data" }
];

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = {}, headers = {} } = options;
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

		const limit = Number(parsed.searchParams.get("sysparm_limit") ?? "20");
		const offset = Number(parsed.searchParams.get("sysparm_offset") ?? "0");
		rows = rows.slice(offset, offset + limit);

		// getTableRecords (returnHeaders=false) returns data.result directly
		return createMockResponse({ body: { result: rows } });
	};
}

async function callAndGetPayload(
	args: Parameters<typeof handleGetSpPages>[0]
): Promise<{ records: Array<Record<string, any>>; meta: Record<string, any> }> {
	const result = await handleGetSpPages(args);
	return JSON.parse(result.content[0].text);
}

async function callAndGetPayloadWidgets(
	args: Parameters<typeof handleGetSpWidgets>[0]
): Promise<{ records: Array<Record<string, any>>; meta: Record<string, any> }> {
	const result = await handleGetSpWidgets(args);
	return JSON.parse(result.content[0].text);
}

describe("service portal pagination wire test", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("handleGetSpPages - wire calls", () => {
		it("should send default sysparm_limit=20 & sysparm_offset=0", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpPages));

			await handleGetSpPages({});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=20");
			expect(calledUrl).toContain("sysparm_offset=0");
			// Should still send default fields
			expect(calledUrl).toContain("sysparm_fields=sys_id%2Cid%2Ctitle%2Cshort_description%2Ccategory");
		});

		it("should respect explicit offset", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpPages));

			await handleGetSpPages({ offset: 10 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_offset=10");
			expect(calledUrl).toContain("sysparm_limit=20"); // default limit
			// Should still send default fields
			expect(calledUrl).toContain("sysparm_fields=sys_id%2Cid%2Ctitle%2Cshort_description%2Ccategory");
		});

		it("should map order_by/order_dir desc to ORDERBYDESC in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpPages));

			await handleGetSpPages({ order_by: "title", order_dir: "desc" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("ORDERBYDESCtitle");
		});

		it("should map order_by without a direction to ORDERBY in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpPages));

			await handleGetSpPages({ order_by: "id" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("ORDERBYid");
		});
	});

	describe("handleGetSpWidgets - wire calls", () => {
		it("should send default sysparm_limit=20 & sysparm_offset=0", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpWidgets));

			await handleGetSpWidgets({});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=20");
			expect(calledUrl).toContain("sysparm_offset=0");
			// Should still send default fields
			expect(calledUrl).toContain("sysparm_fields=sys_id%2Cname%2Cid%2Cdescription%2Ccategory");
		});

		it("should respect explicit offset", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpWidgets));

			await handleGetSpWidgets({ offset: 5 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_offset=5");
			expect(calledUrl).toContain("sysparm_limit=20"); // default limit
			// Should still send default fields
			expect(calledUrl).toContain("sysparm_fields=sys_id%2Cname%2Cid%2Cdescription%2Ccategory");
		});

		it("should map order_by/order_dir desc to ORDERBYDESC in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpWidgets));

			await handleGetSpWidgets({ order_by: "name", order_dir: "desc" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("ORDERBYDESCname");
		});

		it("should map order_by without a direction to ORDERBY in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockSpWidgets));

			await handleGetSpWidgets({ order_by: "id" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("ORDERBYid");
		});
	});
});