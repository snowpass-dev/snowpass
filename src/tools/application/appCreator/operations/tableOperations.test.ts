/**
 * Tests for App Creator table operations (creation + menu modules)
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock the app creator service
vi.mock("../../../../services/appcreator/index.js", () => ({
	performAppCreatorAction: vi.fn()
}));

// Mock logger
vi.mock("../../../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Mock resolvers
vi.mock("../resolvers.js", () => ({
	normalizeTableName: vi.fn((tableName: string, scopeStr?: string) => {
		if (!scopeStr) return tableName;
		const tname = String(tableName).trim();
		if (!(tname.startsWith(`${scopeStr}_`) || tname.startsWith(`${scopeStr}.`))) {
			return `${scopeStr}_${tname}`;
		}
		return tname;
	})
}));

// Import after mocks are set up
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import {
	prepareTableCreation,
	handleTableCreation,
	handleMenuModuleCreation
} from "./tableOperations.js";

describe("prepareTableCreation", () => {
	it("should return a copy of the create params unchanged when no scope string", () => {
		const create = { name: "to_do", label: "To Do" };

		const result = prepareTableCreation(create);

		expect(result).toEqual(create);
		expect(result).not.toBe(create);
	});

	it("should normalize the table name with the scope prefix", () => {
		const result = prepareTableCreation(
			{ name: "to_do", label: "To Do" },
			"x_snc_demo"
		);

		expect(result.name).toBe("x_snc_demo_to_do");
		expect(result.label).toBe("To Do");
	});

	it("should leave already-prefixed names untouched", () => {
		const result = prepareTableCreation(
			{ name: "x_snc_demo_to_do", label: "To Do" },
			"x_snc_demo"
		);

		expect(result.name).toBe("x_snc_demo_to_do");
	});
});

describe("handleTableCreation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should delegate to performAppCreatorAction with create_table parameters", async () => {
		const serviceResult = { result: "worker_1" };
		(performAppCreatorAction as Mock).mockResolvedValueOnce(serviceResult);

		const create = { name: "to_do", label: "To Do", is_extendable: true };
		const result = await handleTableCreation({
			action: "create_table",
			appScopeSysId: "scope_1",
			create,
			waitForCompletion: true,
			pollEveryMs: 500,
			timeoutMs: 60000,
			createMenuModules: false,
			menuModulesRoles: ["admin"],
			instanceUrl: "https://dev12345.service-now.com"
		} as any);

		expect(performAppCreatorAction).toHaveBeenCalledWith({
			action: "create_table",
			appScopeSysId: "scope_1",
			create,
			waitForCompletion: true,
			pollEveryMs: 500,
			timeoutMs: 60000,
			createMenuModules: false,
			menuModulesRoles: ["admin"],
			instanceUrl: "https://dev12345.service-now.com"
		});
		expect(result).toBe(serviceResult);
	});

	it("should propagate service failures", async () => {
		(performAppCreatorAction as Mock).mockRejectedValueOnce(
			new Error("ServiceNow API error: 400 - bad request")
		);

		await expect(
			handleTableCreation({
				action: "create_table",
				appScopeSysId: "scope_1",
				create: { name: "to_do", label: "To Do" },
				waitForCompletion: false,
				pollEveryMs: 2000,
				timeoutMs: 120000
			} as any)
		).rejects.toThrow("ServiceNow API error: 400");
	});
});

describe("handleMenuModuleCreation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should delegate to performAppCreatorAction with create_menu_modules parameters", async () => {
		const serviceResult = { result: [{ name: "To Do" }] };
		(performAppCreatorAction as Mock).mockResolvedValueOnce(serviceResult);

		const menuParams = { name: "To Do", tables: ["x_snc_demo_to_do"], roles: ["user"] };
		const result = await handleMenuModuleCreation({
			action: "create_menu_modules",
			appScopeSysId: "scope_1",
			createMenuModulesParams: menuParams,
			waitForCompletion: false,
			pollEveryMs: 2000,
			timeoutMs: 120000
		} as any);

		expect(performAppCreatorAction).toHaveBeenCalledWith({
			action: "create_menu_modules",
			appScopeSysId: "scope_1",
			createMenuModulesParams: menuParams,
			waitForCompletion: false,
			pollEveryMs: 2000,
			timeoutMs: 120000
		});
		expect(result).toBe(serviceResult);
	});
});
