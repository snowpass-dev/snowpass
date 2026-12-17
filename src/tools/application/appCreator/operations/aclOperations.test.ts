/**
 * Tests for App Creator ACL operations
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
	resolveRoleSysId: vi.fn()
}));

// Import after mocks are set up
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import { resolveRoleSysId } from "../resolvers.js";
import { resolveAclRoles, handleAclAddition } from "./aclOperations.js";

const READ_ONLY = { read: true, write: false, delete: false, create: false };

describe("resolveAclRoles", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return empty accessControls when list is empty", async () => {
		const result = await resolveAclRoles({ accessControls: [] });

		expect(result).toEqual({ accessControls: [] });
		expect(resolveRoleSysId).not.toHaveBeenCalled();
	});

	it("should return empty accessControls when accessControls is missing", async () => {
		const result = await resolveAclRoles({} as any);

		expect(result).toEqual({ accessControls: [] });
		expect(resolveRoleSysId).not.toHaveBeenCalled();
	});

	it("should pass roleName through unchanged when no scope string given", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("role_1");

		const result = await resolveAclRoles({
			accessControls: [{ roleName: "admin", permissions: READ_ONLY }]
		});

		expect(resolveRoleSysId).toHaveBeenCalledWith(undefined, "admin", undefined);
		expect(result).toEqual({
			accessControls: [{ roleSysId: "role_1", permissions: READ_ONLY }]
		});
	});

	it("should prefix unscoped role names with the scope string", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("role_2");

		await resolveAclRoles(
			{ accessControls: [{ roleName: "admin", permissions: READ_ONLY }] },
			"x_snc_demo"
		);

		expect(resolveRoleSysId).toHaveBeenCalledWith(undefined, "x_snc_demo.admin", undefined);
	});

	it("should not double-prefix already-scoped role names", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("role_3");

		await resolveAclRoles(
			{ accessControls: [{ roleName: "x_snc_demo.admin", permissions: READ_ONLY }] },
			"x_snc_demo"
		);

		expect(resolveRoleSysId).toHaveBeenCalledWith(undefined, "x_snc_demo.admin", undefined);
	});

	it("should accept underscore-scoped role names unchanged", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("role_4");

		await resolveAclRoles(
			{ accessControls: [{ roleName: "x_snc_demo_admin", permissions: READ_ONLY }] },
			"x_snc_demo"
		);

		expect(resolveRoleSysId).toHaveBeenCalledWith(undefined, "x_snc_demo_admin", undefined);
	});

	it("should forward explicit roleSysId and instanceUrl", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("explicit_role_sys_id");

		const result = await resolveAclRoles(
			{
				accessControls: [
					{ roleSysId: "explicit_role_sys_id", permissions: READ_ONLY }
				]
			},
			undefined,
			"https://dev12345.service-now.com"
		);

		expect(resolveRoleSysId).toHaveBeenCalledWith(
			"explicit_role_sys_id",
			undefined,
			"https://dev12345.service-now.com"
		);
		expect(result.accessControls[0].roleSysId).toBe("explicit_role_sys_id");
	});

	it("should throw when a control has no permissions object", async () => {
		(resolveRoleSysId as Mock).mockResolvedValueOnce("role_5");

		await expect(
			resolveAclRoles({
				accessControls: [{ roleName: "admin" } as any]
			})
		).rejects.toThrow("Each access control must include a permissions object");
	});

	it("should resolve multiple controls in order", async () => {
		(resolveRoleSysId as Mock)
			.mockResolvedValueOnce("role_a")
			.mockResolvedValueOnce("role_b");

		const result = await resolveAclRoles({
			accessControls: [
				{ roleName: "admin", permissions: READ_ONLY },
				{ roleSysId: "sys_9", permissions: { read: true, write: true, delete: true, create: true } }
			]
		});

		expect((resolveRoleSysId as Mock).mock.calls[0][1]).toBe("admin");
		expect((resolveRoleSysId as Mock).mock.calls[1][0]).toBe("sys_9");
		expect(result.accessControls).toEqual([
			{ roleSysId: "role_a", permissions: READ_ONLY },
			{ roleSysId: "role_b", permissions: { read: true, write: true, delete: true, create: true } }
		]);
	});
});

describe("handleAclAddition", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should throw when table name is missing", async () => {
		await expect(
			handleAclAddition({
				action: "add_acls",
				appScopeSysId: "scope_1",
				addAcls: { accessControls: [] },
				waitForCompletion: false,
				pollEveryMs: 2000,
				timeoutMs: 120000
			} as any)
		).rejects.toThrow("Table name is required for ACL addition operation");

		expect(performAppCreatorAction).not.toHaveBeenCalled();
	});

	it("should throw when ACL parameters are missing", async () => {
		await expect(
			handleAclAddition({
				action: "add_acls",
				appScopeSysId: "scope_1",
				table: "t1",
				waitForCompletion: false,
				pollEveryMs: 2000,
				timeoutMs: 120000
			} as any)
		).rejects.toThrow("ACL parameters are required for ACL addition operation");

		expect(performAppCreatorAction).not.toHaveBeenCalled();
	});

	it("should delegate to performAppCreatorAction with add_acls parameters", async () => {
		const aclResult = { result: [{ sys_id: "acl1" }] };
		(performAppCreatorAction as Mock).mockResolvedValueOnce(aclResult);

		const result = await handleAclAddition({
			action: "add_acls",
			appScopeSysId: "scope_1",
			table: "x_snc_demo_to_do",
			addAcls: {
				accessControls: [{ roleSysId: "role_1", permissions: READ_ONLY }]
			},
			waitForCompletion: false,
			pollEveryMs: 2000,
			timeoutMs: 120000,
			instanceUrl: "https://dev12345.service-now.com"
		} as any);

		expect(performAppCreatorAction).toHaveBeenCalledWith({
			action: "add_acls",
			appScopeSysId: "scope_1",
			table: "x_snc_demo_to_do",
			addAcls: {
				accessControls: [{ roleSysId: "role_1", permissions: READ_ONLY }]
			},
			waitForCompletion: false,
			pollEveryMs: 2000,
			timeoutMs: 120000,
			instanceUrl: "https://dev12345.service-now.com"
		});
		expect(result).toBe(aclResult);
	});
});
