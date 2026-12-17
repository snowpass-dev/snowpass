/**
 * createTableAcl tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock services
vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn()
}));

// Mock logger
vi.mock("@utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Mock toolHelpers
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		}
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

// Import after mocks are set up
import { createTableRecord } from "../../services/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { createTableAclTool, handleCreateTableAcl } from "./createTableAcl.js";

const mockCreatedAcl = {
	sys_id: "acl_123",
	name: "incident",
	operation: "read",
	type: "record",
	active: "true"
};

describe("createTableAcl tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("createTableAclTool definition", () => {
		it("should have the correct name", () => {
			expect(createTableAclTool.name).toBe("create_table_acl");
		});

		it("should have a description", () => {
			expect(createTableAclTool.description).toBeDefined();
		});

		it("should require table, operation, and type parameters", () => {
			expect(createTableAclTool.inputSchema.required).toContain("table");
			expect(createTableAclTool.inputSchema.required).toContain("operation");
			expect(createTableAclTool.inputSchema.required).toContain("type");
		});

		it("should have optional parameters", () => {
			const props = createTableAclTool.inputSchema.properties as Record<string, any>;
			expect(props.decision_type).toBeDefined();
			expect(props.security_attribute).toBeDefined();
			expect(props.admin_overrides).toBeDefined();
			expect(props.field).toBeDefined();
			expect(props.condition).toBeDefined();
			expect(props.script).toBeDefined();
			expect(props.active).toBeDefined();
		});
	});

	describe("handleCreateTableAcl", () => {
		it("should create ACL successfully", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, acl: mockCreatedAcl })
			);
		});

		it("should call createTableRecord with sys_security_acl table", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.any(Object), undefined, false, undefined);
		});

		it("should set name from table parameter", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "sys_user",
				operation: "write",
				type: "record"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ name: "sys_user" }), undefined, false, undefined);
		});

		it("should include operation and type", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "delete",
				type: "field"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({
					operation: "delete",
					type: "field"
				}), undefined, false, undefined);
		});

		it("should set active to true by default", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ active: "true" }), undefined, false, undefined);
		});

		it("should set active to false when specified", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				active: false
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ active: "false" }), undefined, false, undefined);
		});

		it("should include decision_type when provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				decision_type: "allow"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ decision_type: "allow" }), undefined, false, undefined);
		});

		it("should include security_attribute when provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				security_attribute: "sec_attr_123"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ security_attribute: "sec_attr_123" }), undefined, false, undefined);
		});

		it("should include admin_overrides when provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				admin_overrides: false
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ admin_overrides: "false" }), undefined, false, undefined);
		});

		it("should include field only for field-type ACLs", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "field",
				field: "short_description"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ field: "short_description" }), undefined, false, undefined);
		});

		it("should not include field for record-type ACLs", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				field: "short_description"
			});

			const callData = (createTableRecord as Mock).mock.calls[0][1];
			expect(callData.field).toBeUndefined();
		});

		it("should include condition when provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				condition: "active=true"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ condition: "active=true" }), undefined, false, undefined);
		});

		it("should include script when provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedAcl);

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record",
				script: "answer = true;"
			});

			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_security_acl",
				expect.objectContaining({ script: "answer = true;" }), undefined, false, undefined);
		});

		it("should handle API errors gracefully", async () => {
			(createTableRecord as Mock).mockRejectedValueOnce(new Error("ACL creation failed"));

			await handleCreateTableAcl({
				table: "incident",
				operation: "read",
				type: "record"
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "ACL creation failed");
		});
	});
});
