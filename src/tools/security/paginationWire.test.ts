/**
 * get_table_acls pagination wire tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the utils barrel — cuts the utils → clientCapabilities → server → toolsets
// chain, which would otherwise re-enter this file's still-initializing tool module.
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
import { handleGetTableAcls } from "./getTableAcls.js";

// Sample mock data
const mockAcls = [
	{
		name: "incident",
		operation: "read",
		type: "record",
		condition: "",
		script: "",
		active: "true"
	},
	{
		name: "incident",
		operation: "write",
		type: "record",
		condition: "active=true",
		script: "function(){return true;}",
		active: "true"
	},
	{
		name: "incident",
		operation: "delete",
		type: "record",
		condition: "",
		script: "",
		active: "false"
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

		// getTableRecords is called with returnHeaders=true, so tableGet unwraps
		// data.result out of the parsed JSON body.
		return createMockResponse({ body: { result: rows } });
	};
}

async function callAndGetPayload(
	args: Parameters<typeof handleGetTableAcls>[0]
): Promise<{ records: Array<Record<string, any>>; meta: Record<string, any> }> {
	const result = await handleGetTableAcls(args);
	return JSON.parse(result.content[0].text);
}

describe("get_table_acls pagination wire test", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("handleGetTableAcls - wire calls", () => {
		it("should send default sysparm_limit=20 & sysparm_offset=0", async () => {
			(request as Mock).mockImplementation(mockInstance(mockAcls));

			await handleGetTableAcls({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=20");
			expect(calledUrl).toContain("sysparm_offset=0");
			// Should query sys_security_acl with name=incident
			expect(calledUrl).toContain("sysparm_query=name%3Dincident");
		});

		it("should respect explicit offset", async () => {
			(request as Mock).mockImplementation(mockInstance(mockAcls));

			await handleGetTableAcls({ table: "incident", offset: 10 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_offset=10");
			expect(calledUrl).toContain("sysparm_limit=20"); // default limit
			// Should query sys_security_acl with name=incident
			expect(calledUrl).toContain("sysparm_query=name%3Dincident");
		});

		it("should map order_by/order_dir desc to ORDERBYDESC in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockAcls));

			await handleGetTableAcls({ table: "incident", order_by: "name", order_dir: "desc" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("name%3Dincident%5EORDERBYDESCname");
		});

		it("should map order_by without a direction to ORDERBY in the query", async () => {
			(request as Mock).mockImplementation(mockInstance(mockAcls));

			await handleGetTableAcls({ table: "incident", order_by: "operation" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("name%3Dincident%5EORDERBYoperation");
		});

		it("should clamp limit above 100 and report a note instead of erroring", async () => {
			(request as Mock).mockImplementation(mockInstance(mockAcls));

			const { meta } = await callAndGetPayload({ table: "incident", limit: 500 });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=100");
			expect(meta.limit).toBe(100);
			expect(meta.notes).toHaveLength(1);
			expect(meta.notes[0]).toContain("500");
			expect(meta.notes[0]).toContain("100");
		});
	});
});