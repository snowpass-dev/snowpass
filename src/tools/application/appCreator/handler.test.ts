/**
 * Tests for App Creator Table Operations handler
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock resolvers
vi.mock("./resolvers.js", () => ({
	resolveAppScopeSysId: vi.fn(),
	fetchScopeRecord: vi.fn(),
	normalizeTableName: vi.fn((tableName: string, scopeStr?: string) => {
		if (!scopeStr) return tableName;
		const tname = String(tableName).trim();
		if (!(tname.startsWith(`${scopeStr}_`) || tname.startsWith(`${scopeStr}.`))) {
			return `${scopeStr}_${tname}`;
		}
		return tname;
	})
}));

// Mock validators (per-test behavior set via mockReturnValue)
vi.mock("./validators.js", () => ({
	validateInputParameters: vi.fn()
}));

// Mock operation handlers
vi.mock("./operations/tableOperations.js", () => ({
	handleTableCreation: vi.fn(),
	handleMenuModuleCreation: vi.fn()
}));
vi.mock("./operations/columnOperations.js", () => ({
	handleColumnAddition: vi.fn()
}));
vi.mock("./operations/aclOperations.js", () => ({
	handleAclAddition: vi.fn(),
	resolveAclRoles: vi.fn()
}));

// Mock toolHelpers
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		}
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	}),
	handleServiceNowError: vi.fn()
}));

// Import after mocks are set up
import { validateInputParameters } from "./validators.js";
import { resolveAppScopeSysId, fetchScopeRecord } from "./resolvers.js";
import {
	handleTableCreation,
	handleMenuModuleCreation
} from "./operations/tableOperations.js";
import { handleColumnAddition } from "./operations/columnOperations.js";
import { handleAclAddition, resolveAclRoles } from "./operations/aclOperations.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { handleAppCreatorTableOperations } from "./handler.js";

const SCOPE_SYS_ID = "scope_sys_id_123";

function baseParams(overrides: Record<string, unknown> = {}) {
	return {
		action: "create_table",
		appScopeSysId: SCOPE_SYS_ID,
		waitForCompletion: false,
		pollEveryMs: 2000,
		timeoutMs: 120000,
		...overrides
	} as any;
}

describe("handleAppCreatorTableOperations", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Default: input passes validation
		(validateInputParameters as Mock).mockReturnValue(null);
		(resolveAppScopeSysId as Mock).mockResolvedValue(SCOPE_SYS_ID);
		(fetchScopeRecord as Mock).mockResolvedValue({
			scopeRecord: { scope: "x_snc_demo", name: "Demo App" },
			scopeStr: "x_snc_demo"
		});
	});

	it("should return the validation error without resolving anything", async () => {
		(validateInputParameters as Mock).mockReturnValueOnce(
			"create parameter is required for create_table action"
		);

		const result = await handleAppCreatorTableOperations(baseParams());

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			"create parameter is required for create_table action"
		);
		expect(result.isError).toBe(true);
		expect(resolveAppScopeSysId).not.toHaveBeenCalled();
		expect(handleTableCreation).not.toHaveBeenCalled();
	});

	it("should create a table end-to-end and wrap the result", async () => {
		const opResult = { result: "worker_1" };
		(handleTableCreation as Mock).mockResolvedValueOnce(opResult);

		const create = { name: "to_do", label: "To Do" };
		const result = await handleAppCreatorTableOperations(
			baseParams({ appName: "Demo App", create })
		);

		expect(resolveAppScopeSysId).toHaveBeenCalledWith(
			SCOPE_SYS_ID,
			"Demo App",
			undefined,
			undefined
		);
		expect(fetchScopeRecord).toHaveBeenCalledWith(SCOPE_SYS_ID, undefined);

		// Table name normalized with the scope prefix
		expect(handleTableCreation).toHaveBeenCalledTimes(1);
		const passed = (handleTableCreation as Mock).mock.calls[0][0];
		expect(passed).toEqual({
			action: "create_table",
			appScopeSysId: SCOPE_SYS_ID,
			table: undefined,
			create: { name: "x_snc_demo_to_do", label: "To Do" },
			addColumns: undefined,
			addAcls: undefined,
			createMenuModulesParams: undefined,
			waitForCompletion: false,
			pollEveryMs: 2000,
			timeoutMs: 120000,
			createMenuModules: undefined,
			menuModulesRoles: undefined,
			instanceUrl: undefined
		});
		// Original create params are not mutated
		expect(create.name).toBe("to_do");

		expect(createToolResponse).toHaveBeenCalledWith({ success: true, result: opResult });
		expect(result.content[0].text).toContain("worker_1");
	});

	it("should normalize the table argument for add_columns", async () => {
		(handleColumnAddition as Mock).mockResolvedValueOnce({ result: "worker_2" });

		await handleAppCreatorTableOperations(
			baseParams({
				action: "add_columns",
				table: "to_do",
				addColumns: { columns: [{ name: "priority", type: "choice" }] }
			})
		);

		const passed = (handleColumnAddition as Mock).mock.calls[0][0];
		expect(passed.table).toBe("x_snc_demo_to_do");
		expect(passed.action).toBe("add_columns");
		expect(createToolResponse).toHaveBeenCalledWith({
			success: true,
			result: { result: "worker_2" }
		});
	});

	it("should skip normalization when no scope string is available", async () => {
		(fetchScopeRecord as Mock).mockResolvedValueOnce({
			scopeRecord: null,
			scopeStr: undefined
		});
		(handleColumnAddition as Mock).mockResolvedValueOnce({ result: "worker_3" });

		await handleAppCreatorTableOperations(
			baseParams({
				action: "add_columns",
				table: "plain_table",
				addColumns: { columns: [{ name: "f", type: "string" }] }
			})
		);

		const passed = (handleColumnAddition as Mock).mock.calls[0][0];
		expect(passed.table).toBe("plain_table");
	});

	it("should resolve ACL roles for add_acls and pass the resolved ACLs through", async () => {
		const rawAcls = {
			accessControls: [{ roleName: "admin", permissions: { read: true, write: true, delete: false, create: false } }]
		};
		const resolvedAcls = {
			accessControls: [{ roleSysId: "role_1", permissions: { read: true, write: true, delete: false, create: false } }]
		};
		(resolveAclRoles as Mock).mockResolvedValueOnce(resolvedAcls);
		(handleAclAddition as Mock).mockResolvedValueOnce({ result: [{ sys_id: "acl1" }] });

		await handleAppCreatorTableOperations(
			baseParams({
				action: "add_acls",
				table: "to_do",
				addAcls: rawAcls,
				instanceUrl: "https://dev12345.service-now.com"
			})
		);

		expect(resolveAclRoles).toHaveBeenCalledWith(
			rawAcls,
			"x_snc_demo",
			"https://dev12345.service-now.com"
		);
		const passed = (handleAclAddition as Mock).mock.calls[0][0];
		expect(passed.action).toBe("add_acls");
		expect(passed.addAcls).toEqual(resolvedAcls);
		expect(passed.instanceUrl).toBe("https://dev12345.service-now.com");
	});

	it("should not call resolveAclRoles when addAcls is absent", async () => {
		(handleAclAddition as Mock).mockResolvedValueOnce({ result: [] });

		await handleAppCreatorTableOperations(
			baseParams({ action: "add_acls", table: "to_do" })
		);

		expect(resolveAclRoles).not.toHaveBeenCalled();
		expect(handleAclAddition).toHaveBeenCalledTimes(1);
	});

	it("should delegate create_menu_modules to handleMenuModuleCreation", async () => {
		const menuParams = { name: "To Do", tables: ["x_snc_demo_to_do"] };
		(handleMenuModuleCreation as Mock).mockResolvedValueOnce({ result: [{ name: "To Do" }] });

		await handleAppCreatorTableOperations(
			baseParams({ action: "create_menu_modules", createMenuModulesParams: menuParams })
		);

		expect(handleMenuModuleCreation).toHaveBeenCalledTimes(1);
		const passed = (handleMenuModuleCreation as Mock).mock.calls[0][0];
		expect(passed.action).toBe("create_menu_modules");
		expect(passed.createMenuModulesParams).toEqual(menuParams);
		expect(createToolResponse).toHaveBeenCalledWith({
			success: true,
			result: { result: [{ name: "To Do" }] }
		});
	});

	it("should return an error response for an unsupported action", async () => {
		const result = await handleAppCreatorTableOperations(
			baseParams({ action: "bogus_action" })
		);

		expect(createToolResponse).toHaveBeenCalledWith(null, "Unsupported action: bogus_action");
		expect(result.isError).toBe(true);
		expect(handleTableCreation).not.toHaveBeenCalled();
	});

	it("should return an error response when scope resolution fails", async () => {
		(resolveAppScopeSysId as Mock).mockRejectedValueOnce(
			new Error("Unable to resolve application scope sys_id.")
		);

		const result = await handleAppCreatorTableOperations(baseParams({ appName: "Ghost" }));

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			"Unable to resolve application scope sys_id."
		);
		expect(result.isError).toBe(true);
	});

	it("should stringify non-Error rejections", async () => {
		(handleTableCreation as Mock).mockRejectedValueOnce("plain string failure");

		const result = await handleAppCreatorTableOperations(baseParams());

		expect(createToolResponse).toHaveBeenCalledWith(null, "plain string failure");
		expect(result.isError).toBe(true);
	});
});
