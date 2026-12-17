/**
 * Type definitions for App Creator Table Operations
 */
import { Tool } from "@modelcontextprotocol/server";
import { AppCreatorAction } from "../../../services/appcreator/index.js";

/**
 * Column definition for table creation and column addition
 */
export interface ColumnDefinition {
	name: string;
	label?: string;
	type: string;
	reference?: string;
	default_value?: string;
	display?: boolean;
	mandatory?: boolean;
	length?: number;
	choices?: Array<{
		label: string;
		value: string;
	}>;
}

/**
 * Auto number configuration for table creation
 */
export interface AutoNumberConfig {
	prefix: string;
	number?: number;
	digits?: number | string;
}

/**
 * Table creation parameters
 */
export interface TableCreateParams {
	name: string;
	label: string;
	is_extendable?: boolean;
	domain_separate?: boolean;
	extends?: string;
	auto_number?: AutoNumberConfig;
	columns?: ColumnDefinition[];
}

/**
 * Column addition parameters
 */
export interface ColumnAddParams {
	columns: ColumnDefinition[];
}

/**
 * Permission configuration for ACLs
 */
export interface PermissionConfig {
	read: boolean;
	write: boolean;
	delete: boolean;
	create: boolean;
}

/**
 * Access control definition for ACL operations
 */
export interface AccessControlDefinition {
	roleName?: string;
	roleSysId?: string;
	permissions: PermissionConfig;
}

/**
 * Resolved access control with sys_id
 */
export interface ResolvedAccessControl {
	roleSysId: string;
	permissions: PermissionConfig;
}

/**
 * ACL addition parameters
 */
export interface AclAddParams {
	accessControls: AccessControlDefinition[];
}

/**
 * Resolved ACL parameters
 */
export interface ResolvedAclParams {
	accessControls: ResolvedAccessControl[];
}

/**
 * Menu module creation parameters
 */
export interface MenuModuleParams {
	name: string;
	tables: string[];
	roles?: string[];
}

/**
 * Common parameters for all operations
 */
export interface CommonOperationParams {
	waitForCompletion?: boolean;
	pollEveryMs?: number;
	timeoutMs?: number;
}

/**
 * App Creator Table Operations input parameters
 */
export interface AppCreatorTableOperationsParams {
	action: AppCreatorAction;
	appScopeSysId?: string;
	appName?: string;
	appScope?: string;
	table?: string;
	create?: TableCreateParams;
	addColumns?: ColumnAddParams;
	addAcls?: AclAddParams;
	createMenuModulesParams?: MenuModuleParams;
	waitForCompletion?: boolean;
	pollEveryMs?: number;
	timeoutMs?: number;
	createMenuModules?: boolean;
	menuModulesRoles?: string[];
	instanceUrl?: string;
}

/**
 * Parameters for the performAppCreatorAction service function
 */
export interface AppCreatorActionParams {
	action: AppCreatorAction;
	appScopeSysId: string;
	table?: string;
	create?: TableCreateParams;
	addColumns?: ColumnAddParams;
	addAcls?: ResolvedAclParams;
	createMenuModulesParams?: MenuModuleParams;
	waitForCompletion: boolean;
	pollEveryMs: number;
	timeoutMs: number;
	createMenuModules?: boolean;
	menuModulesRoles?: string[];
	instanceUrl?: string;
}

/**
 * Tool response structure
 */
export interface ToolResponse {
	success: boolean;
	result: any;
}

/**
 * Tool definition schema for app creator table operations
 */
export const appCreatorTableOperationsSchema = {
	type: "object",
	properties: {
		action: {
			type: "string",
			description:
				"The action to perform: create_table, add_columns, add_acls, or create_menu_modules",
			enum: ["create_table", "add_columns", "add_acls", "create_menu_modules"]
		},
		appScopeSysId: {
			type: "string",
			description: "The sys_id of the application scope"
		},
		appName: {
			type: "string",
			description: "Name of the application (tool will resolve scope sys_id automatically)",
			nullable: true
		},
		appScope: {
			type: "string",
			description:
				"Application scope string (e.g., x_snc_my_app). Used to resolve scope sys_id automatically",
			nullable: true
		},
		table: {
			type: "string",
			description: "The name of the table (required for add_columns and add_acls)",
			nullable: true
		},
		// Create table parameters
		create: {
			type: "object",
			description: "Parameters for table creation (required for create_table action)",
			properties: {
				name: { type: "string", description: "The name of the table" },
				label: { type: "string", description: "The label for the table" },
				is_extendable: {
					type: "boolean",
					description: "Whether the table is extendable",
					nullable: true
				},
				domain_separate: {
					type: "boolean",
					description: "Whether the table is domain separated",
					nullable: true
				},
				extends: { type: "string", description: "The table to extend", nullable: true },
				auto_number: {
					type: "object",
					description: "Auto number configuration",
					properties: {
						prefix: { type: "string", description: "Prefix for auto-numbered field" },
						number: { type: "number", description: "Starting number", nullable: true },
						digits: {
							type: ["number", "string"],
							description: "Number of digits",
							nullable: true
						}
					},
					required: ["prefix"],
					nullable: true
				},
				columns: {
					type: "array",
					description: "Columns to create with the table",
					items: {
						type: "object",
						properties: {
							name: { type: "string", description: "Column name" },
							label: { type: "string", description: "Column label", nullable: true },
							type: { type: "string", description: "Column type" },
							reference: {
								type: "string",
								description: "Reference table (for reference type)",
								nullable: true
							},
							default_value: {
								type: "string",
								description: "Default value",
								nullable: true
							},
							display: {
								type: "boolean",
								description: "Whether this is a display field",
								nullable: true
							},
							mandatory: {
								type: "boolean",
								description: "Whether the field is mandatory",
								nullable: true
							},
							length: {
								type: "number",
								description: "Field length (for string type)",
								nullable: true
							},
							choices: {
								type: "array",
								description: "Choices for choice fields",
								items: {
									type: "object",
									properties: {
										label: { type: "string", description: "Choice label" },
										value: { type: "string", description: "Choice value" }
									},
									required: ["label", "value"]
								},
								nullable: true
							}
						},
						required: ["name", "type"]
					},
					nullable: true
				}
			},
			required: ["name", "label"],
			nullable: true
		},
		// Add columns parameters
		addColumns: {
			type: "object",
			description: "Parameters for adding columns (required for add_columns action)",
			properties: {
				columns: {
					type: "array",
					description: "Columns to add to the table",
					items: {
						type: "object",
						properties: {
							name: { type: "string", description: "Column name" },
							label: { type: "string", description: "Column label", nullable: true },
							type: { type: "string", description: "Column type" },
							reference: {
								type: "string",
								description: "Reference table (for reference type)",
								nullable: true
							},
							default_value: {
								type: "string",
								description: "Default value",
								nullable: true
							},
							display: {
								type: "boolean",
								description: "Whether this is a display field",
								nullable: true
							},
							mandatory: {
								type: "boolean",
								description: "Whether the field is mandatory",
								nullable: true
							},
							length: {
								type: "number",
								description: "Field length (for string type)",
								nullable: true
							},
							choices: {
								type: "array",
								description: "Choices for choice fields",
								items: {
									type: "object",
									properties: {
										label: { type: "string", description: "Choice label" },
										value: { type: "string", description: "Choice value" }
									},
									required: ["label", "value"]
								},
								nullable: true
							}
						},
						required: ["name", "type"]
					}
				}
			},
			required: ["columns"],
			nullable: true
		},
		// Add ACLs parameters
		addAcls: {
			type: "object",
			description: "Parameters for adding ACLs (required for add_acls action)",
			properties: {
				accessControls: {
					type: "array",
					description: "Access controls to add to the table",
					items: {
						type: "object",
						properties: {
							roleName: {
								type: "string",
								description:
									"The name of the role (preferred). The tool will resolve its sys_id",
								nullable: true
							},
							roleSysId: { type: "string", description: "The sys_id of the role" },
							permissions: {
								type: "object",
								properties: {
									read: { type: "boolean", description: "Read permission" },
									write: { type: "boolean", description: "Write permission" },
									delete: { type: "boolean", description: "Delete permission" },
									create: { type: "boolean", description: "Create permission" }
								},
								required: ["read", "write", "delete", "create"]
							}
						},
						required: ["permissions"]
					}
				}
			},
			required: ["accessControls"],
			nullable: true
		},
		waitForCompletion: {
			type: "boolean",
			description:
				"Whether to wait for the operation to complete (only applicable for create_table and add_columns)",
			nullable: true
		},
		pollEveryMs: {
			type: "number",
			description:
				"Polling interval in milliseconds (only applicable when waitForCompletion is true)",
			nullable: true
		},
		timeoutMs: {
			type: "number",
			description: "Timeout in milliseconds (only applicable when waitForCompletion is true)",
			nullable: true
		},
		createMenuModules: {
			type: "boolean",
			description:
				"Whether to automatically create menu modules for tables (only applicable for create_table action)",
			nullable: true
		},
		menuModulesRoles: {
			type: "array",
			description:
				"Roles to assign to the menu modules (only applicable when createMenuModules is true)",
			items: {
				type: "string"
			},
			nullable: true
		},
		createMenuModulesParams: {
			type: "object",
			description:
				"Parameters for creating menu modules (required for create_menu_modules action)",
			properties: {
				name: {
					type: "string",
					description: "The name of the application module to add in menu"
				},
				tables: {
					type: "array",
					description: "List of table names to create menu modules for",
					items: {
						type: "string"
					}
				},
				roles: {
					type: "array",
					description: "List of roles to assign to the menu modules",
					items: {
						type: "string"
					},
					nullable: true
				}
			},
			required: ["name", "tables"],
			nullable: true
		},
		instanceUrl: {
			type: "string",
			description:
				"Optional. Full origin URL of the target ServiceNow instance (e.g., 'https://acme.service-now.com'). When provided, credentials are captured automatically from a browser login, keyed by this URL. If omitted, falls back to SNOWPASS_BASE_URL + SNOWPASS_AUTH_TYPE configured at startup.",
			nullable: true
		}
	},
	required: ["action"]
};
