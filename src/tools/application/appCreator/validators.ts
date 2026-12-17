/**
 * Validators for App Creator Table Operations
 * Handles input validation for different operations
 */
import { AppCreatorTableOperationsParams } from "./types.js";

/**
 * Validate parameters for table creation
 */
export function validateTableCreation(params: AppCreatorTableOperationsParams): string | null {
	if (!params.create) {
		return "create parameter is required for create_table action";
	}

	if (!params.create.name || !params.create.label) {
		return "Table name and label are required for table creation";
	}

	return null;
}

/**
 * Validate parameters for column addition
 */
export function validateColumnAddition(params: AppCreatorTableOperationsParams): string | null {
	if (!params.table) {
		return "table parameter is required for add_columns action";
	}

	if (!params.addColumns || !params.addColumns.columns || !params.addColumns.columns.length) {
		return "addColumns parameter with at least one column is required for add_columns action";
	}

	// Validate each column has required fields
	for (const column of params.addColumns.columns) {
		if (!column.name || !column.type) {
			return "Each column must have a name and type";
		}

		// Validate reference type has reference table
		if (column.type === "reference" && !column.reference) {
			return `Column '${column.name}' is of reference type but missing reference table`;
		}

		// Validate choice type has choices
		if (column.type === "choice" && (!column.choices || !column.choices.length)) {
			return `Column '${column.name}' is of choice type but missing choices`;
		}
	}

	return null;
}

/**
 * Validate parameters for ACL addition
 */
export function validateAclAddition(params: AppCreatorTableOperationsParams): string | null {
	if (!params.table) {
		return "table parameter is required for add_acls action";
	}

	if (
		!params.addAcls ||
		!params.addAcls.accessControls ||
		!params.addAcls.accessControls.length
	) {
		return "addAcls parameter with at least one access control is required for add_acls action";
	}

	// Validate each access control has required fields
	for (const acl of params.addAcls.accessControls) {
		if (!acl.permissions) {
			return "Each access control must include a permissions object";
		}

		if (!acl.roleName && !acl.roleSysId) {
			return "Each access control must include either roleName or roleSysId";
		}

		// Validate permissions object has required fields
		const permissions = acl.permissions;
		if (
			typeof permissions.read !== "boolean" ||
			typeof permissions.write !== "boolean" ||
			typeof permissions.delete !== "boolean" ||
			typeof permissions.create !== "boolean"
		) {
			return "Permissions object must include read, write, delete, and create boolean values";
		}
	}

	return null;
}

/**
 * Validate parameters for menu module creation
 */
export function validateMenuModuleCreation(params: AppCreatorTableOperationsParams): string | null {
	if (!params.createMenuModulesParams) {
		return "createMenuModulesParams is required for create_menu_modules action";
	}

	const { name, tables } = params.createMenuModulesParams;

	if (!name) {
		return "createMenuModulesParams must include a name";
	}

	if (!tables || !Array.isArray(tables) || tables.length === 0) {
		return "createMenuModulesParams must include a non-empty tables array";
	}

	return null;
}

/**
 * Validate input parameters based on action
 */
export function validateInputParameters(params: AppCreatorTableOperationsParams): string | null {
	if (!params.action) {
		return "action parameter is required";
	}

	switch (params.action) {
		case "create_table":
			return validateTableCreation(params);
		case "add_columns":
			return validateColumnAddition(params);
		case "add_acls":
			return validateAclAddition(params);
		case "create_menu_modules":
			return validateMenuModuleCreation(params);
		default:
			return `Unsupported action: ${params.action}`;
	}
}
