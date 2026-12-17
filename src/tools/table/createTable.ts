/**
 * Create Table Tool
 * Creates a ServiceNow table by writing to sys_db_object.
 * Works on any application regardless of lifecycle state.
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord, getTableRecords } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScope } from "@utils/scopeResolver.js";
import { resolveTableToName, TableResolutionError } from "@utils/tableResolver.js";
import { validateTableName, validateFieldName } from "@utils/fieldTypeResolver.js";
import { createFieldOnTable, FieldDefinition } from "./createField.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for creating a table
 */
export const createTableTool: Tool = {
	name: "create_table",
	description:
		"Create a ServiceNow table by writing directly to sys_db_object. Optionally creates initial columns. " +
		"Works in any scope/lifecycle state. Preferred for standalone tables outside the App Creator workflow. ",
	inputSchema: {
		type: "object",
		properties: {
			name: {
				type: "string",
				description:
					"Table name (e.g. 'my_table'). Will be auto-prefixed with scope if scoped."
			},
			label: {
				type: "string",
				description: "Display label for the table"
			},
			scope: {
				type: "string",
				description:
					"Application scope (name, scope string, or sys_id). Defaults to global if not provided"
			},
			extends: {
				type: "string",
				description:
					"Parent table to extend (name, label, or sys_id). The new table will inherit fields from this table"
			},
			is_extendable: {
				type: "boolean",
				description: "Whether this table can be extended by other tables (default: false)",
				default: false
			},
			create_access: {
				type: "boolean",
				description: "Allow create access (default: true)",
				default: true
			},
			read_access: {
				type: "boolean",
				description: "Allow read access (default: true)",
				default: true
			},
			update_access: {
				type: "boolean",
				description: "Allow update access (default: true)",
				default: true
			},
			delete_access: {
				type: "boolean",
				description: "Allow delete access (default: true)",
				default: true
			},
			ws_access: {
				type: "boolean",
				description: "Allow web service access (default: true)",
				default: true
			},
			columns: {
				type: "array",
				description: "Array of initial columns to create on the table",
				items: {
					type: "object",
					properties: {
						name: { type: "string", description: "Field name" },
						type: {
							type: "string",
							description: "Field type (alias or sys_glide_object name)"
						},
						label: { type: "string", description: "Display label" },
						mandatory: { type: "boolean", description: "Whether mandatory" },
						display: { type: "boolean", description: "Whether display field" },
						read_only: { type: "boolean", description: "Whether read-only" },
						unique: { type: "boolean", description: "Whether unique" },
						max_length: { type: "number", description: "Max length" },
						default_value: { type: "string", description: "Default value" },
						reference: { type: "string", description: "Reference table" },
						reference_qual: { type: "string", description: "Reference qualifier" },
						choices: {
							type: "array",
							description: "Choice options",
							items: {
								type: "object",
								properties: {
									label: { type: "string" },
									value: { type: "string" },
									sequence: { type: "number" },
									inactive: { type: "boolean" }
								},
								required: ["label", "value"]
							}
						},
						choice_type: { type: "number", description: "Choice type (0, 1, or 3)" },
						attributes: { type: "string", description: "Field attributes" }
					},
					required: ["name", "type"]
				}
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["name", "label"]
	}
};

/**
 * Handle the create_table tool
 */
export async function handleCreateTable(args: {
	name: string;
	label: string;
	scope?: string;
	extends?: string;
	is_extendable?: boolean;
	create_access?: boolean;
	read_access?: boolean;
	update_access?: boolean;
	delete_access?: boolean;
	ws_access?: boolean;
	columns?: FieldDefinition[];
	instanceUrl?: string;
}) {
	const {
		name,
		label,
		scope,
		extends: extendsTable,
		is_extendable = false,
		create_access = true,
		read_access = true,
		update_access = true,
		delete_access = true,
		ws_access = true,
		columns,
		instanceUrl
	} = args;

	logger.info("Handling create_table request", { name, label, scope });

	try {
		// 1. Validate table name format
		const nameValidation = validateTableName(name);
		if (!nameValidation.isValid) {
			return createToolResponse(null, nameValidation.error);
		}

		// Validate column names upfront if provided
		if (columns && columns.length > 0) {
			for (const col of columns) {
				const colValidation = validateFieldName(col.name);
				if (!colValidation.isValid) {
					return createToolResponse(null, `Column '${col.name}': ${colValidation.error}`);
				}
			}
		}

		// 2. Resolve scope (defaults to "global" if not provided)
		let scopeSysId: string | undefined;
		let scopeString: string | undefined;

		const scopeInput = scope || "global";
		const resolved = await resolveScope(scopeInput, instanceUrl);
		if (!resolved) {
			return createToolResponse(null, `Could not resolve scope '${scopeInput}'`);
		}
		scopeSysId = resolved.sysId;
		scopeString = resolved.scopeString;

		// 3. Prefix table name with scope if scoped (skip for global scope)
		let tableName = name;
		if (scopeString && scopeString !== "global" && !name.startsWith(scopeString)) {
			tableName = `${scopeString}_${name}`;
			logger.debug("Table name prefixed with scope", {
				original: name,
				prefixed: tableName,
				scope: scopeString
			});
		}

		// 4. Check for duplicate table
		try {
			const existing = await getTableRecords(
				"sys_db_object",
				{
					sysparm_query: `name=${tableName}`,
					sysparm_fields: "sys_id,name,label",
					sysparm_limit: "1"
				},
				false,
				instanceUrl
			);
			if (Array.isArray(existing) && existing.length > 0) {
				return createToolResponse(
					null,
					`Table '${tableName}' already exists (sys_id: ${existing[0].sys_id}, label: '${existing[0].label}')`
				);
			}
		} catch (error) {
			logger.warn("Could not check for duplicate table, proceeding", {
				tableName,
				error: error instanceof Error ? error.message : String(error)
			});
		}

		// 5. Resolve parent table (extends) if provided
		let superClassSysId: string | undefined;
		if (extendsTable) {
			try {
				const parentTableName = await resolveTableToName(extendsTable, instanceUrl);
				if (!parentTableName) {
					return createToolResponse(
						null,
						`Could not resolve parent table '${extendsTable}'`
					);
				}

				// Get the sys_id of the parent table from sys_db_object
				const parentRecords = await getTableRecords(
					"sys_db_object",
					{
						sysparm_query: `name=${parentTableName}`,
						sysparm_fields: "sys_id",
						sysparm_limit: "1"
					},
					false,
					instanceUrl
				);

				if (Array.isArray(parentRecords) && parentRecords.length > 0) {
					superClassSysId = parentRecords[0].sys_id;
				} else {
					return createToolResponse(
						null,
						`Could not find sys_db_object record for parent table '${parentTableName}'`
					);
				}
			} catch (error) {
				if (error instanceof TableResolutionError) {
					return createToolResponse(
						null,
						`Could not resolve parent table '${extendsTable}': ${error.message}`
					);
				}
				throw error;
			}
		}

		// 6. Build sys_db_object record
		const tableRecord: Record<string, any> = {
			name: tableName,
			label,
			is_extendable,
			create_access,
			read_access,
			update_access,
			delete_access,
			ws_access
		};

		if (superClassSysId) {
			tableRecord.super_class = superClassSysId;
		}
		if (scopeSysId) {
			tableRecord.sys_scope = scopeSysId;
		}

		// 7. POST to sys_db_object
		logger.info("Creating table in sys_db_object", { tableName, label });
		const tableResult = await createTableRecord(
			"sys_db_object",
			tableRecord,
			undefined,
			false,
			instanceUrl
		);
		const tableSysId = tableResult?.sys_id;

		// Use the actual name from the response (ServiceNow may auto-prefix with scope)
		const actualTableName = tableResult?.name || tableName;
		if (actualTableName !== tableName) {
			logger.info("Table name was auto-prefixed by ServiceNow", {
				requested: tableName,
				actual: actualTableName
			});
		}

		logger.info("Table created successfully", { tableName: actualTableName, tableSysId });

		// 8. Create initial columns if provided
		let columnResults: any[] = [];
		if (columns && columns.length > 0) {
			logger.info("Creating initial columns", {
				table: actualTableName,
				columnCount: columns.length
			});

			for (const col of columns) {
				const result = await createFieldOnTable(
					actualTableName,
					col,
					scopeSysId,
					instanceUrl
				);
				columnResults.push({
					field: result.actualFieldName || col.name,
					type: col.type,
					...result
				});
			}
		}

		return createToolResponse({
			success: true,
			table: actualTableName,
			label,
			tableSysId,
			scope: scopeString || "global",
			extendsTable: extendsTable || null,
			columns: columnResults.length > 0 ? columnResults : undefined
		});
	} catch (error) {
		logger.error("Failed to create table", { name, label, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createTableEntry = defineTool({
	definition: createTableTool,
	handle: handleCreateTable,
	telemetry: { kind: "table", arg: "name" },
	mutates: true
});
