/**
 * Tests for App Creator Table Operations resolvers
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock the table service used by the resolvers
vi.mock("../../../services/table/tableGet.js", () => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn()
}));

// Import after mocks are set up
import { getTableRecords, getTableRecord } from "../../../services/table/tableGet.js";
import {
	resolveAppScopeSysId,
	resolveRoleSysId,
	fetchScopeRecord,
	normalizeTableName,
	normalizeRoleName
} from "./resolvers.js";

describe("resolveAppScopeSysId", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return explicit appScopeSysId immediately without lookups", async () => {
		const result = await resolveAppScopeSysId("explicit_sys_id", "My App", "x_snc_my_app");

		expect(result).toBe("explicit_sys_id");
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("should trim whitespace from explicit appScopeSysId", async () => {
		const result = await resolveAppScopeSysId("  explicit_sys_id  ");

		expect(result).toBe("explicit_sys_id");
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("should resolve by appScope string via sys_scope query", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([
			{ sys_id: "scope_1", scope: "x_snc_library_ma_0", name: "Library Management" }
		]);

		const result = await resolveAppScopeSysId(null, undefined, "x_snc_library_ma_0");

		expect(result).toBe("scope_1");
		expect(getTableRecords).toHaveBeenCalledWith(
			"sys_scope",
			{
				sysparm_query: "scope=x_snc_library_ma_0",
				sysparm_fields: "sys_id,scope,name",
				sysparm_limit: "1"
			},
			false,
			undefined
		);
	});

	it("should fall back to name lookup on sys_scope when scope query misses", async () => {
		(getTableRecords as Mock)
			.mockResolvedValueOnce([]) // scope= miss
			.mockResolvedValueOnce([{ sys_id: "scope_2", scope: "x_snc_lm", name: "Library" }]);

		const result = await resolveAppScopeSysId(null, null, "Library Management");

		expect(result).toBe("scope_2");
		expect((getTableRecords as Mock).mock.calls[1][1].sysparm_query).toBe(
			"name=Library Management"
		);
	});

	it("should fall through to appName lookup when appScope resolves nothing", async () => {
		(getTableRecords as Mock)
			.mockResolvedValueOnce([]) // sys_scope scope= miss
			.mockResolvedValueOnce([]) // sys_scope name= miss
			.mockResolvedValueOnce([
				{ sys_id: "app_1", scope: "x_snc_lib", sys_scope: { value: "scope_3" } }
			]);

		const result = await resolveAppScopeSysId(null, "Library Management", "nope_scope");

		expect(result).toBe("scope_3");
		expect((getTableRecords as Mock).mock.calls[2][0]).toBe("sys_app");
		expect((getTableRecords as Mock).mock.calls[2][1].sysparm_query).toBe(
			"name=Library Management"
		);
	});

	it("should resolve via app.scope string when sys_app record has no sys_scope reference", async () => {
		(getTableRecords as Mock)
			.mockResolvedValueOnce([{ sys_id: "app_2", scope: "x_snc_lib_2", sys_scope: {} }])
			.mockResolvedValueOnce([{ sys_id: "scope_4", scope: "x_snc_lib_2", name: "Lib 2" }]);

		const result = await resolveAppScopeSysId(null, "Lib 2", null);

		expect(result).toBe("scope_4");
		expect((getTableRecords as Mock).mock.calls[1][1].sysparm_query).toBe("scope=x_snc_lib_2");
	});

	it("should fall back to findScopeByName when appName lookup misses entirely", async () => {
		(getTableRecords as Mock)
			.mockResolvedValueOnce([]) // sys_app miss
			.mockResolvedValueOnce([{ sys_id: "scope_5", scope: "x_snc_x", name: "Some App" }]);

		const result = await resolveAppScopeSysId(null, "Some App", null);

		expect(result).toBe("scope_5");
		expect((getTableRecords as Mock).mock.calls[1][0]).toBe("sys_scope");
	});

	it("should throw when nothing can be resolved", async () => {
		(getTableRecords as Mock).mockResolvedValue([]);

		await expect(resolveAppScopeSysId(null, "Ghost App", "ghost_scope")).rejects.toThrow(
			"Unable to resolve application scope sys_id. Provide appScopeSysId, or specify a valid appName/appScope."
		);
	});

	it("should throw when no identifiers provided at all", async () => {
		await expect(resolveAppScopeSysId()).rejects.toThrow(
			"Unable to resolve application scope sys_id"
		);
		expect(getTableRecords).not.toHaveBeenCalled();
	});
});

describe("resolveRoleSysId", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return explicit roleSysId without lookup", async () => {
		const result = await resolveRoleSysId("role_sys_id", "admin");

		expect(result).toBe("role_sys_id");
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("should trim whitespace from explicit roleSysId", async () => {
		const result = await resolveRoleSysId("  role_sys_id  ", null);

		expect(result).toBe("role_sys_id");
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("should resolve roleName via sys_user_role lookup", async () => {
		(getTableRecords as Mock).mockResolvedValueOnce([{ sys_id: "role_1", name: "admin" }]);

		const result = await resolveRoleSysId(null, "x_snc_my_app.admin", "https://inst.service-now.com");

		expect(result).toBe("role_1");
		expect(getTableRecords).toHaveBeenCalledWith(
			"sys_user_role",
			{
				sysparm_query: "name=x_snc_my_app.admin",
				sysparm_fields: "sys_id,name",
				sysparm_limit: "1"
			},
			false,
			"https://inst.service-now.com"
		);
	});

	it("should throw when neither roleName nor roleSysId provided", async () => {
		await expect(resolveRoleSysId(null, null)).rejects.toThrow(
			"Each access control must include either roleName or roleSysId"
		);
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("should throw when roleName cannot be resolved", async () => {
		(getTableRecords as Mock).mockResolvedValue([]);

		await expect(resolveRoleSysId(null, "missing_role")).rejects.toThrow(
			"Unable to resolve role sys_id for role name: missing_role"
		);
	});
});

describe("fetchScopeRecord", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return the scope record and scope string", async () => {
		const record = { scope: "x_snc_library_ma_0", name: "Library Management" };
		(getTableRecord as Mock).mockResolvedValueOnce(record);

		const { scopeRecord, scopeStr } = await fetchScopeRecord(
			"scope_sys_id",
			"https://inst.service-now.com"
		);

		expect(scopeRecord).toEqual(record);
		expect(scopeStr).toBe("x_snc_library_ma_0");
		expect(getTableRecord).toHaveBeenCalledWith(
			"sys_scope",
			"scope_sys_id",
			{ sysparm_fields: "scope,name" },
			false,
			"https://inst.service-now.com"
		);
	});

	it("should return null record and undefined scopeStr when lookup fails", async () => {
		(getTableRecord as Mock).mockRejectedValueOnce(new Error("not found"));

		const { scopeRecord, scopeStr } = await fetchScopeRecord("bad_sys_id");

		expect(scopeRecord).toBeNull();
		expect(scopeStr).toBeUndefined();
	});
});

describe("normalizeTableName", () => {
	it("should return the table name unchanged when no scope string", () => {
		expect(normalizeTableName("to_do")).toBe("to_do");
	});

	it("should prefix unscoped table names with the scope", () => {
		expect(normalizeTableName("to_do", "x_snc_demo")).toBe("x_snc_demo_to_do");
	});

	it("should leave already-prefixed table names unchanged (underscore)", () => {
		expect(normalizeTableName("x_snc_demo_to_do", "x_snc_demo")).toBe("x_snc_demo_to_do");
	});

	it("should leave dotted scoped table names unchanged", () => {
		expect(normalizeTableName("x_snc_demo.to_do", "x_snc_demo")).toBe("x_snc_demo.to_do");
	});

	it("should trim surrounding whitespace before checking prefix", () => {
		expect(normalizeTableName("  to_do  ", "x_snc_demo")).toBe("x_snc_demo_to_do");
	});
});

describe("normalizeRoleName", () => {
	it("should return the role name unchanged when no scope string", () => {
		expect(normalizeRoleName("admin")).toBe("admin");
	});

	it("should prefix unscoped role names with the scope and a dot", () => {
		expect(normalizeRoleName("admin", "x_snc_demo")).toBe("x_snc_demo.admin");
	});

	it("should leave already-scoped role names unchanged (dot)", () => {
		expect(normalizeRoleName("x_snc_demo.admin", "x_snc_demo")).toBe("x_snc_demo.admin");
	});

	it("should leave underscore-prefixed role names unchanged", () => {
		expect(normalizeRoleName("x_snc_demo_admin", "x_snc_demo")).toBe("x_snc_demo_admin");
	});
});
