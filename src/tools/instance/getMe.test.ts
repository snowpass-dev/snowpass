/**
 * get_me (generic) tool tests
 *
 * Seams under test:
 * - tool-handler seam: args -> MCP response, `include_management_chain`
 *   default/on/off
 * - mock-instance HTTP boundary: wire-level URLs (current_user + sys_user
 *   params) and instance targeting via `instanceUrl`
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
import { getMeTool, handleGetMe } from "./getMe.js";

const DEFAULT_INSTANCE = "https://test.service-now.com";

const CURRENT_USER = {
	user_sys_id: "abc123",
	user_name: "john.doe",
	user_display_name: "John Doe"
};

const ENRICHED_ROW = {
	sys_id: "abc123",
	name: "John Doe",
	email: "john.doe@example.com",
	department: { display_value: "Engineering", value: "dept1" },
	manager: {
		display_value: "Big Boss",
		link: `${DEFAULT_INSTANCE}/sys_user?sys_id=beef01`
	}
};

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

/** Dispatch mock-instance responses by endpoint path. */
function mockIdentityInstance(opts: { currentUser?: unknown; userRows?: unknown[] }) {
	return async (url: string) => {
		const parsed = new URL(url);
		if (parsed.pathname === "/api/now/ui/user/current_user") {
			return createMockResponse({ body: { result: opts.currentUser ?? null } });
		}
		if (parsed.pathname === "/api/now/table/sys_user") {
			return createMockResponse({ body: { result: opts.userRows ?? [] } });
		}
		return createMockResponse({ statusCode: 404, body: { error: "not found" } });
	};
}

function callUrl(index: number): string {
	return (request as Mock).mock.calls[index][0] as string;
}

describe("get_me tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockImplementation(async (instanceUrl?: string) => ({
			baseUrl: instanceUrl ?? DEFAULT_INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		}));
	});

	describe("getMeTool definition", () => {
		it("has the generic name and a description", () => {
			expect(getMeTool.name).toBe("get_me");
			expect(typeof getMeTool.description).toBe("string");
			expect(getMeTool.description).toContain("instanceUrl");
		});

		it("exposes include_management_chain (default true) and instanceUrl", () => {
			const props = getMeTool.inputSchema.properties as Record<
				string,
				{ default?: unknown }
			>;
			expect(Object.keys(props).sort()).toEqual([
				"include_management_chain",
				"instanceUrl"
			]);
			expect(props.include_management_chain.default).toBe(true);
		});

		it("has no required parameters", () => {
			expect(getMeTool.inputSchema.required).toEqual([]);
		});
	});

	describe("handleGetMe - defaults", () => {
		it("hits current_user then enriches via sys_user with management chain on by default", async () => {
			(request as Mock).mockImplementation(
				mockIdentityInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			const result = await handleGetMe();

			// current_user, sys_user enrichment, then the manager-chain lookup.
			expect(request).toHaveBeenCalledTimes(3);
			expect(new URL(callUrl(0)).pathname).toBe("/api/now/ui/user/current_user");

			const enrichment = new URL(callUrl(1));
			expect(enrichment.pathname).toBe("/api/now/table/sys_user");
			expect(enrichment.searchParams.get("sysparm_query")).toBe("sys_id=abc123");
			expect(enrichment.searchParams.get("sysparm_display_value")).toBe("true");
			expect(enrichment.searchParams.get("sysparm_limit")).toBe("1");
			// The chain walk starts from the standard manager field.
			expect(enrichment.searchParams.get("sysparm_fields")).toContain("manager");
			const lookup = new URL(callUrl(2));
			expect(lookup.pathname).toBe("/api/now/table/sys_user");
			expect(lookup.searchParams.get("sysparm_query")).toBe("sys_idINbeef01");

			const payload = JSON.parse(result.content[0].text);
			expect(payload.user_sys_id).toBe("abc123");
			expect(payload.name).toBe("John Doe");
			expect(payload.management_chain).toEqual([
				{ level: 1, name: "Big Boss", sys_id: "beef01" }
			]);
			// The requested manager field stays in the response.
			expect(payload.manager).toEqual(ENRICHED_ROW.manager);
		});

		it("falls back to the startup-configured instance when instanceUrl is omitted", async () => {
			(request as Mock).mockImplementation(
				mockIdentityInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await handleGetMe();

			expect(resolveContext).toHaveBeenCalledWith(undefined);
			expect(new URL(callUrl(0)).origin).toBe(DEFAULT_INSTANCE);
		});
	});

	describe("handleGetMe - include_management_chain off", () => {
		it("skips the manager walk and leaves the record untouched when disabled", async () => {
			(request as Mock).mockImplementation(
				mockIdentityInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			const result = await handleGetMe({ include_management_chain: false });

			// current_user and enrichment only; no manager-chain lookup.
			expect(request).toHaveBeenCalledTimes(2);

			const payload = JSON.parse(result.content[0].text);
			expect(payload.name).toBe("John Doe");
			expect(payload.management_chain).toBeUndefined();
			expect(payload.manager).toEqual(ENRICHED_ROW.manager);
		});
	});

	describe("handleGetMe - instance targeting", () => {
		it("routes both wire calls to the targeted instance", async () => {
			(request as Mock).mockImplementation(
				mockIdentityInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await handleGetMe({ instanceUrl: "https://custom.service-now.com" });

			expect(resolveContext).toHaveBeenCalledWith("https://custom.service-now.com");
			expect(new URL(callUrl(0)).origin).toBe("https://custom.service-now.com");
			expect(new URL(callUrl(1)).origin).toBe("https://custom.service-now.com");
		});
	});

	describe("handleGetMe - error handling", () => {
		it("returns an isError response on a failing current_user endpoint", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ statusCode: 500, body: { error: "boom" } })
			);

			const result = await handleGetMe();

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain("ServiceNow API error: 500");
		});

		it("returns an isError response when current_user carries no user sys_id", async () => {
			(request as Mock).mockImplementation(
				mockIdentityInstance({ currentUser: { user_name: "x" } })
			);

			const result = await handleGetMe();

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain(
				"Failed to retrieve current user information"
			);
		});
	});
});
