/**
 * Tests for App Creator Table Operations validators
 */
import { describe, it, expect } from "vitest";
import {
	validateTableCreation,
	validateColumnAddition,
	validateAclAddition,
	validateMenuModuleCreation,
	validateInputParameters
} from "./validators.js";

describe("validateTableCreation", () => {
	it("should return error when create parameter is missing", () => {
		const params = { action: "create_table" } as any;
		const result = validateTableCreation(params);
		expect(result).toBe("create parameter is required for create_table action");
	});

	it("should return error when table name is missing", () => {
		const params = {
			action: "create_table",
			create: {
				label: "Test Table"
			}
		} as any;
		const result = validateTableCreation(params);
		expect(result).toBe("Table name and label are required for table creation");
	});

	it("should return error when table label is missing", () => {
		const params = {
			action: "create_table",
			create: {
				name: "test_table"
			}
		} as any;
		const result = validateTableCreation(params);
		expect(result).toBe("Table name and label are required for table creation");
	});

	it("should return error when both name and label are missing", () => {
		const params = {
			action: "create_table",
			create: {}
		} as any;
		const result = validateTableCreation(params);
		expect(result).toBe("Table name and label are required for table creation");
	});

	it("should return null when create parameter has valid name and label", () => {
		const params = {
			action: "create_table",
			create: {
				name: "test_table",
				label: "Test Table"
			}
		} as any;
		const result = validateTableCreation(params);
		expect(result).toBeNull();
	});

	it("should return null when create has optional fields", () => {
		const params = {
			action: "create_table",
			create: {
				name: "test_table",
				label: "Test Table",
				is_extendable: true,
				extends: "parent_table",
				columns: [
					{
						name: "field1",
						type: "string"
					}
				]
			}
		} as any;
		const result = validateTableCreation(params);
		expect(result).toBeNull();
	});
});

describe("validateColumnAddition", () => {
	it("should return error when table parameter is missing", () => {
		const params = {
			action: "add_columns",
			addColumns: {
				columns: [{ name: "col1", type: "string" }]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("table parameter is required for add_columns action");
	});

	it("should return error when addColumns parameter is missing", () => {
		const params = {
			action: "add_columns",
			table: "test_table"
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe(
			"addColumns parameter with at least one column is required for add_columns action"
		);
	});

	it("should return error when columns array is missing", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe(
			"addColumns parameter with at least one column is required for add_columns action"
		);
	});

	it("should return error when columns array is empty", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: []
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe(
			"addColumns parameter with at least one column is required for add_columns action"
		);
	});

	it("should return error when column is missing name", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						type: "string"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("Each column must have a name and type");
	});

	it("should return error when column is missing type", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "field1"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("Each column must have a name and type");
	});

	it("should return error when reference type column is missing reference table", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "user_ref",
						type: "reference"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("Column 'user_ref' is of reference type but missing reference table");
	});

	it("should return error when choice type column is missing choices", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "status",
						type: "choice"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("Column 'status' is of choice type but missing choices");
	});

	it("should return error when choice type column has empty choices array", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "status",
						type: "choice",
						choices: []
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBe("Column 'status' is of choice type but missing choices");
	});

	it("should return null for valid single column", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "field1",
						type: "string"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBeNull();
	});

	it("should return null for valid reference column with reference table", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "user_ref",
						type: "reference",
						reference: "sys_user"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBeNull();
	});

	it("should return null for valid choice column with choices", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "status",
						type: "choice",
						choices: [
							{ label: "Active", value: "active" },
							{ label: "Inactive", value: "inactive" }
						]
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBeNull();
	});

	it("should return null for multiple valid columns", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [
					{
						name: "field1",
						type: "string"
					},
					{
						name: "field2",
						type: "integer"
					},
					{
						name: "user_ref",
						type: "reference",
						reference: "sys_user"
					}
				]
			}
		} as any;
		const result = validateColumnAddition(params);
		expect(result).toBeNull();
	});
});

describe("validateAclAddition", () => {
	it("should return error when table parameter is missing", () => {
		const params = {
			action: "add_acls",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe("table parameter is required for add_acls action");
	});

	it("should return error when addAcls parameter is missing", () => {
		const params = {
			action: "add_acls",
			table: "test_table"
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"addAcls parameter with at least one access control is required for add_acls action"
		);
	});

	it("should return error when accessControls array is missing", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"addAcls parameter with at least one access control is required for add_acls action"
		);
	});

	it("should return error when accessControls array is empty", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: []
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"addAcls parameter with at least one access control is required for add_acls action"
		);
	});

	it("should return error when access control is missing permissions", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin"
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe("Each access control must include a permissions object");
	});

	it("should return error when access control is missing both roleName and roleSysId", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe("Each access control must include either roleName or roleSysId");
	});

	it("should return error when permissions is missing read property", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"Permissions object must include read, write, delete, and create boolean values"
		);
	});

	it("should return error when permissions is missing write property", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"Permissions object must include read, write, delete, and create boolean values"
		);
	});

	it("should return error when permissions is missing delete property", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"Permissions object must include read, write, delete, and create boolean values"
		);
	});

	it("should return error when permissions is missing create property", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, delete: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"Permissions object must include read, write, delete, and create boolean values"
		);
	});

	it("should return error when permissions has non-boolean read value", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: "true", write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBe(
			"Permissions object must include read, write, delete, and create boolean values"
		);
	});

	it("should return null with valid roleName", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBeNull();
	});

	it("should return null with valid roleSysId", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleSysId: "abc123",
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBeNull();
	});

	it("should return null with both roleName and roleSysId", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						roleSysId: "abc123",
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBeNull();
	});

	it("should return null for multiple valid access controls", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, delete: true, create: true }
					},
					{
						roleSysId: "user_role_id",
						permissions: { read: true, write: false, delete: false, create: false }
					}
				]
			}
		} as any;
		const result = validateAclAddition(params);
		expect(result).toBeNull();
	});
});

describe("validateMenuModuleCreation", () => {
	it("should return error when createMenuModulesParams is missing", () => {
		const params = {
			action: "create_menu_modules"
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBe("createMenuModulesParams is required for create_menu_modules action");
	});

	it("should return error when name is missing", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				tables: ["table1", "table2"]
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBe("createMenuModulesParams must include a name");
	});

	it("should return error when tables array is missing", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module"
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBe("createMenuModulesParams must include a non-empty tables array");
	});

	it("should return error when tables array is empty", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: []
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBe("createMenuModulesParams must include a non-empty tables array");
	});

	it("should return error when tables is not an array", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: "table1"
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBe("createMenuModulesParams must include a non-empty tables array");
	});

	it("should return null with valid name and single table", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: ["table1"]
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBeNull();
	});

	it("should return null with valid name and multiple tables", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: ["table1", "table2", "table3"]
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBeNull();
	});

	it("should return null with optional roles included", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: ["table1"],
				roles: ["admin", "user"]
			}
		} as any;
		const result = validateMenuModuleCreation(params);
		expect(result).toBeNull();
	});
});

describe("validateInputParameters", () => {
	it("should return error when action parameter is missing", () => {
		const params = {} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("action parameter is required");
	});

	it("should dispatch to validateTableCreation for create_table action", () => {
		const params = {
			action: "create_table"
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("create parameter is required for create_table action");
	});

	it("should dispatch to validateColumnAddition for add_columns action", () => {
		const params = {
			action: "add_columns"
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("table parameter is required for add_columns action");
	});

	it("should dispatch to validateAclAddition for add_acls action", () => {
		const params = {
			action: "add_acls"
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("table parameter is required for add_acls action");
	});

	it("should dispatch to validateMenuModuleCreation for create_menu_modules action", () => {
		const params = {
			action: "create_menu_modules"
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("createMenuModulesParams is required for create_menu_modules action");
	});

	it("should return error for unsupported action", () => {
		const params = {
			action: "invalid_action"
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBe("Unsupported action: invalid_action");
	});

	it("should return null for valid create_table parameters", () => {
		const params = {
			action: "create_table",
			create: {
				name: "test_table",
				label: "Test Table"
			}
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBeNull();
	});

	it("should return null for valid add_columns parameters", () => {
		const params = {
			action: "add_columns",
			table: "test_table",
			addColumns: {
				columns: [{ name: "field1", type: "string" }]
			}
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBeNull();
	});

	it("should return null for valid add_acls parameters", () => {
		const params = {
			action: "add_acls",
			table: "test_table",
			addAcls: {
				accessControls: [
					{
						roleName: "admin",
						permissions: { read: true, write: true, delete: true, create: true }
					}
				]
			}
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBeNull();
	});

	it("should return null for valid create_menu_modules parameters", () => {
		const params = {
			action: "create_menu_modules",
			createMenuModulesParams: {
				name: "My Module",
				tables: ["table1"]
			}
		} as any;
		const result = validateInputParameters(params);
		expect(result).toBeNull();
	});
});
