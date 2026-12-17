/**
 * get_user (generic) tool tests
 *
 * Seams under test:
 * - tool-handler seam: args -> MCP response, `include_management_chain`
 *   default/on/off, query sanitization, field defaults
 * - mock-instance HTTP boundary: wire-level query params and instance
 *   targeting via `instanceUrl`
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			companionPort: "9999"
		}
	}
}));

// Resolve the per-call context ourselves so instance targeting is observable
// at the wire boundary.
vi.mock("../../auth/contextResolver.js", () => ({
	resolveContext: vi.fn()
}));

// Import after mocks are set up
import { request } from "undici";
import { resolveContext } from "../../auth/contextResolver.js";
import { getUserTool, handleGetUser } from "./getUser.js";

const DEFAULT_INSTANCE = "https://test.service-now.com";

const MOCK_USERS = [
	{
		sys_id: "user12345678901234567890123456",
		name: "John Doe",
		email: "john.doe@example.com",
		user_name: "john.doe",
		title: "Software Engineer",
		manager: {
			display_value: "Big Boss",
			link: `${DEFAULT_INSTANCE}/sys_user?sys_id=beef01`
		}
	},
	{
		sys_id: "user22345678901234567890123456",
		name: "John Smith",
		email: "john.smith@example.com",
		user_name: "john.smith",
		title: "Product Manager",
		manager: {
			display_value: "Big Boss",
			link: `${DEFAULT_INSTANCE}/sys_user?sys_id=beef01`
		}
	}
];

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
			json: vi.fn().mockResolvedValue(body),
			dump: vi.fn().mockResolvedValue(undefined),
			text: vi.fn().mockResolvedValue("")
		}
	};
}

/** A mock instance that honors pagination/ordering wire params on sys_user. */
function mockSysUserInstance(rows: Array<Record<string, unknown>>) {
	return async (url: string) => {
		const parsed = new URL(url);
		if (parsed.pathname !== "/api/now/table/sys_user") {
			return createMockResponse({ statusCode: 404, body: { error: "not found" } });
		}

		const query = parsed.searchParams.get("sysparm_query") ?? "";
		let result = [...rows];

		const descMatch = /ORDERBYDESC([A-Za-z0-9_]+)/.exec(query);
		const ascMatch = descMatch ? null : /ORDERBY([A-Za-z0-9_]+)/.exec(query);
		if (descMatch) {
			const field = descMatch[1];
			result.sort((a, b) => String(b[field]).localeCompare(String(a[field])));
		} else if (ascMatch) {
			const field = ascMatch[1];
			result.sort((a, b) => String(a[field]).localeCompare(String(b[field])));
		}

		const limit = Number(parsed.searchParams.get("sysparm_limit") ?? "20");
		const offset = Number(parsed.searchParams.get("sysparm_offset") ?? "0");
		result = result.slice(offset, offset + limit);

		return createMockResponse({ body: { result } });
	};
}

function callUrl(index: number): string {
	return (request as Mock).mock.calls[index][0] as string;
}

async function payloadOf(result: { content: Array<{ text: string }> }) {
	return JSON.parse(result.content[0].text);
}

describe("get_user tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockImplementation(async (instanceUrl?: string) => ({
			baseUrl: instanceUrl ?? DEFAULT_INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		}));
	});

	describe("getUserTool definition", () => {
		it("has the generic name and a description", () => {
			expect(getUserTool.name).toBe("get_user");
			expect(typeof getUserTool.description).toBe("string");
			expect(getUserTool.description).toContain("instanceUrl");
		});

		it("requires name and exposes the lookup inputs plus instanceUrl", () => {
			expect(getUserTool.inputSchema.required).toEqual(["name"]);
			const props = getUserTool.inputSchema.properties as Record<string, unknown>;
			expect(Object.keys(props).sort()).toEqual([
				"email",
				"fields",
				"include_management_chain",
				"instanceUrl",
				"limit",
				"name",
				"offset",
				"order_by",
				"order_dir"
			]);
		});

		it("keeps the canonical pagination defaults", () => {
			const props = getUserTool.inputSchema.properties as Record<
				string,
				{ default?: unknown; enum?: string[] }
			>;
			expect(props.limit.default).toBe(20);
			expect(props.offset.default).toBe(0);
			expect(props.order_dir.enum).toEqual(["asc", "desc"]);
			expect(props.include_management_chain.default).toBe(true);
		});
	});

	describe("handleGetUser - defaults", () => {
		it("sends nameLIKE with default pagination and resolves the management chain", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			const result = await handleGetUser({ name: "John" });

			const url = new URL(callUrl(0));
			expect(url.pathname).toBe("/api/now/table/sys_user");
			expect(url.searchParams.get("sysparm_query")).toBe("nameLIKEJohn");
			expect(url.searchParams.get("sysparm_limit")).toBe("20");
			expect(url.searchParams.get("sysparm_offset")).toBe("0");
			expect(url.searchParams.get("sysparm_display_value")).toBe("true");
			expect(url.searchParams.get("sysparm_fields")).toContain("sys_id");
			expect(url.searchParams.get("sysparm_fields")).toContain("manager");
			// One manager-chain lookup for the shared manager.
			expect(request).toHaveBeenCalledTimes(2);
			expect(new URL(callUrl(1)).searchParams.get("sysparm_query")).toBe("sys_idINbeef01");

			const payload = await payloadOf(result);
			expect(Array.isArray(payload.records)).toBe(true);
			expect(payload.records).toHaveLength(2);
			expect(payload.records[0]).toHaveProperty(
				"sys_id",
				"user12345678901234567890123456"
			);
			// Enriched with the resolved management chain; the requested manager field stays.
			expect(payload.records[0].management_chain).toEqual([
				{ level: 1, name: "Big Boss", sys_id: "beef01" }
			]);
			expect(payload.records[0].manager).toEqual(MOCK_USERS[0].manager);
			expect(payload.meta).toMatchObject({ returned: 2, offset: 0, limit: 20 });
		});

		it("respects explicit pagination and ordering inputs", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			const result = await handleGetUser({
				name: "John",
				limit: 1,
				offset: 1,
				order_by: "name",
				order_dir: "desc"
			});

			const url = new URL(callUrl(0));
			expect(url.searchParams.get("sysparm_limit")).toBe("1");
			expect(url.searchParams.get("sysparm_offset")).toBe("1");
			expect(url.searchParams.get("sysparm_query")).toBe(
				"nameLIKEJohn^ORDERBYDESCname"
			);

			const payload = await payloadOf(result);
			expect(payload.records).toHaveLength(1);
			// desc order is [Smith, Doe]; offset 1 skips the first record.
			expect(payload.records[0].name).toBe("John Doe");
		});

		it("appends an email filter when provided", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John", email: "john.doe@example.com" });

			const url = new URL(callUrl(0));
			expect(url.searchParams.get("sysparm_query")).toBe(
				"nameLIKEJohn^email=john.doe@example.com"
			);
		});

		it("strips encoded-query operator characters from user input", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John^OR^NQadmin", email: "a^b@example.com" });

			const url = new URL(callUrl(0));
			expect(url.searchParams.get("sysparm_query")).toBe(
				"nameLIKEJohnORNQadmin^email=ab@example.com"
			);
		});
	});

	describe("handleGetUser - include_management_chain off", () => {
		it("skips the manager walk and keeps records untouched when disabled", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			const result = await handleGetUser({
				name: "John",
				include_management_chain: false
			});

			// The search only; no manager-chain lookup.
			expect(request).toHaveBeenCalledTimes(1);

			const payload = await payloadOf(result);
			expect(payload.records[0]).not.toHaveProperty("management_chain");
			expect(payload.records[0].manager).toEqual(MOCK_USERS[0].manager);
		});
	});

	describe("handleGetUser - fields handling", () => {
		it("uses the default field list when none is specified", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John" });

			const fields = new URL(callUrl(0)).searchParams.get("sysparm_fields") ?? "";
			expect(fields).toContain("name");
			expect(fields).toContain("email");
			expect(fields).toContain("user_name");
			expect(fields).toContain("title");
		});

		it("uses trimmed custom fields (empty/whitespace falls back to defaults)", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John", fields: "  sys_id,name  " });
			await handleGetUser({ name: "John", fields: "" });

			// Each search is followed by a manager-chain lookup; read the searches only.
			const searches = (request as Mock).mock.calls
				.map(([url]) => new URL(url as string).searchParams)
				.filter((params) => params.get("sysparm_query")?.startsWith("nameLIKE"));
			const first = searches[0]?.get("sysparm_fields") ?? "";
			const second = searches[1]?.get("sysparm_fields") ?? "";
			// manager is appended for the chain walk when custom fields omit it.
			expect(first).toBe("sys_id,name,manager");
			expect(second).toContain("name");
			expect(second).not.toMatch(/^\s*,/);
		});
	});

	describe("handleGetUser - instance targeting", () => {
		it("routes the wire call to the targeted instance", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John", instanceUrl: "https://custom.service-now.com" });

			expect(resolveContext).toHaveBeenCalledWith("https://custom.service-now.com");
			expect(new URL(callUrl(0)).origin).toBe("https://custom.service-now.com");
		});

		it("falls back to the startup-configured instance when instanceUrl is omitted", async () => {
			(request as Mock).mockImplementation(mockSysUserInstance(MOCK_USERS));

			await handleGetUser({ name: "John" });

			expect(resolveContext).toHaveBeenCalledWith(undefined);
			expect(new URL(callUrl(0)).origin).toBe(DEFAULT_INSTANCE);
		});
	});

	describe("handleGetUser - error handling", () => {
		it("returns an isError response when the API fails", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ statusCode: 500, body: { error: "boom" } })
			);

			const result = await handleGetUser({ name: "John" });

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain("ServiceNow API error: 500");
		});
	});
});
