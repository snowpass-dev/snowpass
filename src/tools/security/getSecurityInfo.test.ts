/**
 * getSecurityInfo tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { securityInfoTool, handleGetSecurityInfo } from "./getSecurityInfo.js";

const mockAcls = [
	{
		name: "incident",
		operation: "read",
		type: "record",
		condition: "",
		active: "true"
	},
	{
		name: "incident",
		operation: "write",
		type: "record",
		condition: "active=true",
		active: "true"
	}
];

const mockFieldAcls = [
	{
		name: "incident",
		field: "priority",
		operation: "read",
		condition: "",
		active: "true"
	},
	{
		name: "incident",
		field: "description",
		operation: "write",
		condition: "category!=security",
		active: "false"
	}
];

const mockRoleAcls = [
	{
		"sys_security_acl.name": "incident",
		"sys_user_role.name": "admin"
	},
	{
		"sys_security_acl.name": "incident",
		"sys_user_role.name": "incident_manager"
	}
];

describe("getSecurityInfo tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("securityInfoTool definition", () => {
		it("should have the correct name", () => {
			expect(securityInfoTool.name).toBe("get_security_info");
		});

		it("should have a description", () => {
			expect(securityInfoTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(securityInfoTool.inputSchema.required).toContain("table");
		});

		it("should have table in properties", () => {
			expect(securityInfoTool.inputSchema.properties).toHaveProperty("table");
		});
	});

	describe("handleGetSecurityInfo", () => {
		it("should return security info in MCP response format", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			const result = await handleGetSecurityInfo({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON object with tableAcls, fieldAcls, and roleRequirements", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			const result = await handleGetSecurityInfo({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed).toHaveProperty("tableAcls");
			expect(parsed).toHaveProperty("fieldAcls");
			expect(parsed).toHaveProperty("roleRequirements");
		});

		it("should call getTableRecords at least twice (for ACLs and field ACLs)", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenCalledTimes(3);
		});

		it("should query sys_security_acl table for ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				1,
				"sys_security_acl",
				expect.objectContaining({
					sysparm_query: "name=incident"
				}),
				true,
				undefined
			);
		});

		it("should query sys_security_acl table for field ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				2,
				"sys_security_acl",
				expect.objectContaining({
					sysparm_query: "name=incident^type=field"
				}),
				true,
				undefined
			);
		});

		it("should query sys_security_acl_role table for role ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				3,
				"sys_security_acl_role",
				expect.objectContaining({
					sysparm_query: "sys_security_acl.name=incident"
				}),
				true,
				undefined
			);
		});

		it("should include ACLs in response", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			const result = await handleGetSecurityInfo({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.tableAcls).toEqual(mockAcls);
			expect(parsed.tableAcls.length).toBe(2);
		});

		it("should include field ACLs in response", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			const result = await handleGetSecurityInfo({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.fieldAcls).toEqual(mockFieldAcls);
			expect(parsed.fieldAcls.length).toBe(2);
		});

		it("should include role requirements in response", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: mockAcls })
				.mockResolvedValueOnce({ result: mockFieldAcls })
				.mockResolvedValueOnce({ result: mockRoleAcls });

			const result = await handleGetSecurityInfo({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.roleRequirements).toEqual(mockRoleAcls);
			expect(parsed.roleRequirements.length).toBe(2);
		});

		it("should handle empty ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			const result = await handleGetSecurityInfo({ table: "nonexistent_table" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.tableAcls).toEqual([]);
			expect(parsed.fieldAcls).toEqual([]);
			expect(parsed.roleRequirements).toEqual([]);
		});

		it("should work with different tables", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			await handleGetSecurityInfo({ table: "sys_user" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				1,
				"sys_security_acl",
				expect.objectContaining({
					sysparm_query: "name=sys_user"
				}),
				true,
				undefined
			);
		});

		it("should request correct fields for ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				1,
				"sys_security_acl",
				expect.objectContaining({
					sysparm_fields: "name,operation,type,condition,active"
				}),
				true,
				undefined
			);
		});

		it("should request correct fields for field ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				2,
				"sys_security_acl",
				expect.objectContaining({
					sysparm_fields: "name,field,operation,condition,active"
				}),
				true,
				undefined
			);
		});

		it("should request correct fields for role ACLs", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			await handleGetSecurityInfo({ table: "incident" });

			expect(getTableRecords).toHaveBeenNthCalledWith(
				3,
				"sys_security_acl_role",
				expect.objectContaining({
					sysparm_fields: "sys_security_acl.name,sys_user_role.name"
				}),
				true,
				undefined
			);
		});

		it("should log info when handler is called", async () => {
			(getTableRecords as Mock)
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] })
				.mockResolvedValueOnce({ result: [] });

			await handleGetSecurityInfo({ table: "incident" });

			expect(logger.info).toHaveBeenCalledWith("Getting security info", {
				table: "incident"
			});
		});

		it("should propagate errors from getTableRecords", async () => {
			const error = new Error("Database connection failed");
			(getTableRecords as Mock).mockRejectedValueOnce(error);

			await expect(handleGetSecurityInfo({ table: "incident" })).rejects.toThrow(
				"Database connection failed"
			);
		});
	});
});
