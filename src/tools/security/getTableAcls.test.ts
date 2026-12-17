/**
 * getTableAcls tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock services
vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

// Mock logger
vi.mock("../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Import after mocks are set up
import { getTableRecords } from "../../services/index.js";
import { tableAclsTool, handleGetTableAcls } from "./getTableAcls.js";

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

describe("getTableAcls tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableAclsTool definition", () => {
		it("should have the correct name", () => {
			expect(tableAclsTool.name).toBe("get_table_acls");
		});

		it("should have a description", () => {
			expect(tableAclsTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableAclsTool.inputSchema.required).toContain("table");
		});
	});

	describe("handleGetTableAcls", () => {
		it("should return ACLs in MCP response format", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: mockAcls });

			const result = await handleGetTableAcls({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON array of ACLs", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: mockAcls });

			const result = await handleGetTableAcls({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(Array.isArray(parsed.records)).toBe(true);
			expect(parsed.records.length).toBe(3);
			expect(parsed.meta).toMatchObject({ returned: 3, offset: 0, limit: 20 });
		});

		it("should query sys_security_acl table", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			await handleGetTableAcls({ table: "incident" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({
					sysparm_query: "name=incident^ORDERBYsys_id"
				}),
				true, undefined);
		});

		it("should format ACL data correctly", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: mockAcls });

			const result = await handleGetTableAcls({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			const readAcl = parsed.records[0];
			expect(readAcl).toEqual({
				name: "incident",
				operation: "read",
				type: "record",
				condition: "",
				hasScript: false,
				active: true
			});
		});

		it("should convert hasScript to boolean based on script content", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: mockAcls });

			const result = await handleGetTableAcls({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			const readAcl = parsed.records[0]; // No script
			expect(readAcl.hasScript).toBe(false);

			const writeAcl = parsed.records[1]; // Has script
			expect(writeAcl.hasScript).toBe(true);
		});

		it("should convert active string to boolean", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: mockAcls });

			const result = await handleGetTableAcls({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.records[0].active).toBe(true);
			expect(parsed.records[2].active).toBe(false);
		});

		it("should handle empty ACL results", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			const result = await handleGetTableAcls({ table: "nonexistent_table" });
			const parsed = JSON.parse(result.content[0].text);

			expect(parsed.records).toEqual([]);
			expect(parsed.meta).toMatchObject({ returned: 0, hasMore: false });
		});

		it("should work with different tables", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			await handleGetTableAcls({ table: "sys_user" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({
					sysparm_query: "name=sys_user^ORDERBYsys_id"
				}),
				true, undefined);
		});

		it("should request correct fields", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			await handleGetTableAcls({ table: "incident" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({
					sysparm_fields: "name,operation,type,condition,script,active"
				}),
				true, undefined);
		});
	});
});
