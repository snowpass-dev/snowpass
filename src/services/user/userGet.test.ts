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

const BOSS_SYS_ID = "beef0123456789abcdef0123456789ab";

const ENRICHED_ROW = {
	sys_id: "abc123",
	name: "John Doe",
	email: "john.doe@example.com",
	department: { display_value: "Engineering", value: "dept1" },
	manager: {
		display_value: "Big Boss",
		link: `https://test.service-now.com/api/now/table/sys_user/${BOSS_SYS_ID}`
	}
};

/** The manager's sys_user row, as the chain walk's sys_idIN lookup returns it. */
const BOSS_ROW = { sys_id: BOSS_SYS_ID, name: "Big Boss", manager: "" };

/**
 * Dispatch mock-instance responses by endpoint path. `sys_idIN` queries on
 * sys_user (the manager-chain lookup) are answered from `directory`.
 */
function mockInstance(opts: {
	currentUser?: unknown;
	userRows?: unknown[];
	directory?: Array<{ sys_id: string }>;
}) {
	return async (url: string) => {
		const parsed = new URL(url);
		if (parsed.pathname === "/api/now/ui/user/current_user") {
			return createMockResponse({ body: { result: opts.currentUser ?? null } });
		}
		if (parsed.pathname === "/api/now/table/sys_user") {
			const query = parsed.searchParams.get("sysparm_query") ?? "";
			if (query.startsWith("sys_idIN")) {
				const ids = query.slice("sys_idIN".length).split(",");
				const rows = (opts.directory ?? []).filter((row) => ids.includes(row.sys_id));
				return createMockResponse({ body: { result: rows } });
			}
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

			await getCurrentUser(false);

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

		it("requests the standard manager field and no custom fields", async () => {
			(request as Mock).mockImplementation(
				mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] })
			);

			await getCurrentUser(false);

			const fields = (new URL(callUrl(1)).searchParams.get("sysparm_fields") ?? "").split(",");
			expect(fields).toContain("manager");
			expect(fields.filter((f) => f.startsWith("u_"))).toEqual([]);
		});

		it("walks the manager reference by default", async () => {
			(request as Mock).mockImplementation(
				mockInstance({
					currentUser: CURRENT_USER,
					userRows: [ENRICHED_ROW],
					directory: [BOSS_ROW]
				})
			);

			await getCurrentUser();

			expect(request).toHaveBeenCalledTimes(3);
			const lookup = new URL(callUrl(2));
			expect(lookup.pathname).toBe("/api/now/table/sys_user");
			expect(lookup.searchParams.get("sysparm_query")).toBe(`sys_idIN${BOSS_SYS_ID}`);
			expect(lookup.searchParams.get("sysparm_fields")).toBe("sys_id,name,manager");
		});

		it("skips the manager walk when includeManagementChain is false", async () => {
			(request as Mock).mockImplementation(
				mockInstance({
					currentUser: CURRENT_USER,
					userRows: [ENRICHED_ROW],
					directory: [BOSS_ROW]
				})
			);

			await getCurrentUser(false);

			expect(request).toHaveBeenCalledTimes(2);
		});

		it("merges enrichment into the current user and adds the management chain", async () => {
			(request as Mock).mockImplementation(
				mockInstance({
					currentUser: CURRENT_USER,
					userRows: [ENRICHED_ROW],
					directory: [BOSS_ROW]
				})
			);

			const result = await getCurrentUser();

			expect(result.user_sys_id).toBe("abc123");
			expect(result.name).toBe("John Doe");
			expect(result.management_chain).toEqual([
				{ level: 1, name: "Big Boss", sys_id: BOSS_SYS_ID }
			]);
			expect(result.management_chain_text).toBe("Big Boss");
			// The requested manager field stays in the response.
			expect(result.manager).toEqual(ENRICHED_ROW.manager);
		});

		it("keeps the user's details when the manager lookup fails", async () => {
			const base = mockInstance({ currentUser: CURRENT_USER, userRows: [ENRICHED_ROW] });
			(request as Mock).mockImplementation(async (url: string) => {
				const query = new URL(url).searchParams.get("sysparm_query") ?? "";
				if (query.startsWith("sys_idIN")) {
					return createMockResponse({ statusCode: 403, body: { error: "denied" } });
				}
				return base(url);
			});

			const result = await getCurrentUser();

			expect(result.name).toBe("John Doe");
			// The reference's display value still names the direct manager.
			expect(result.management_chain).toEqual([
				{ level: 1, name: "Big Boss", sys_id: BOSS_SYS_ID }
			]);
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
			expect(result.manager).toEqual(ENRICHED_ROW.manager);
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
