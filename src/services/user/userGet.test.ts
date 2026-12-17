/**
 * Generic identity service tests.
 *
 * Seams: service public functions with HTTP mocked at the undici boundary
 * (mock-instance HTTP seam) — wire-level query params and response shaping.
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
import { getCurrentUser, getUsers } from "./userGet.js";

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
	u_mgmt_level1: { display_value: "Big Boss", link: "https://test.service-now.com/sys_user?sys_id=beef01" }
};

/** Dispatch mock-instance responses by endpoint path. */
function mockInstance(opts: { currentUser?: unknown; userRows?: unknown[] }) {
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

describe("userGet service", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getCurrentUser", () => {
		it("fetches the standard current_user endpoint then enriches from sys_user", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await getCurrentUser();

			expect(request).toHaveBeenCalledTimes(2);
			expect(callUrl(0)).toContain("/api/now/ui/user/current_user");
			expect(callUrl(1)).toContain("/api/now/table/sys_user");
			expect(callUrl(1)).toContain("sys_id%3Dabc123");
			expect(callUrl(1)).toContain("sysparm_limit=1");
			// Display values on.
			expect(callUrl(1)).toContain("sysparm_display_value=true");
		});

		it("throws when the current_user response carries no user_sys_id", async () => {
			(request as Mock).mockImplementation(mockInstance({ currentUser: { user_name: "x" } }));

			await expect(getCurrentUser()).rejects.toThrow(
				"Failed to retrieve current user information"
			);
		});

		it("requests management chain fields by default", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await getCurrentUser();

			expect(callUrl(1)).toContain("u_mgmt_level1");
		});

		it("omits management chain fields when includeManagementChain is false", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await getCurrentUser(false);

			expect(callUrl(1)).not.toContain("u_mgmt_level1");
		});

		it("merges enrichment into the current user and parses the management chain", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			const result = await getCurrentUser();

			expect(result.user_sys_id).toBe("abc123");
			expect(result.name).toBe("John Doe");
			expect(result.management_chain).toEqual([
				{ level: 1, name: "Big Boss", sys_id: "beef01" }
			]);
			// Raw mgmt fields are stripped from the response.
			expect(result.u_mgmt_level1).toBeUndefined();
		});

		it("returns the bare current user when enrichment comes back empty", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [] })
			);

			const result = await getCurrentUser();

			expect(result).toEqual(CURRENT_USER);
			expect(result.management_chain).toBeUndefined();
		});

		it("returns the bare current user when management chain parsing is disabled", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			const result = await getCurrentUser(false);

			expect(result.name).toBe("John Doe");
			expect(result.management_chain).toBeUndefined();
			expect(result.u_mgmt_level1).toEqual(ENRICHED_ROW.u_mgmt_level1);
		});

		it("throws on a failing current_user endpoint", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ statusCode: 500, body: { error: "boom" } })
			);

			await expect(getCurrentUser()).rejects.toThrow("ServiceNow API error: 500");
		});
	});

	describe("getUsers", () => {
		it("queries sys_user with the given params and display values on", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ userRows: [ENRICHED_ROW] })
			);

			await getUsers({
				sysparm_query: "nameLIKEJohn",
				sysparm_limit: "20",
				sysparm_offset: "0"
			});

			const url = callUrl(0);
			expect(url).toContain("/api/now/table/sys_user");
			expect(url).toContain("sysparm_query=nameLIKEJohn");
			expect(url).toContain("sysparm_limit=20");
			expect(url).toContain("sysparm_offset=0");
			expect(url).toContain("sysparm_display_value=true");
		});

		it("lets an explicit sysparm_display_value in params win", async () => {
			(request as Mock).mockImplementation(mockInstance({ userRows: [] }));

			await getUsers({ sysparm_display_value: "both" });

			expect(callUrl(0)).toContain("sysparm_display_value=both");
		});

		it("returns the row array", async () => {
			(request as Mock).mockImplementation(mockInstance({ userRows: [ENRICHED_ROW] }));

			const rows = await getUsers();

			expect(Array.isArray(rows)).toBe(true);
			expect(rows).toHaveLength(1);
			expect(rows[0].sys_id).toBe("abc123");
		});
	});
});
