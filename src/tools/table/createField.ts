/**
 * Create Field Tool
 * Creates a field on a ServiceNow table by writing to sys_dictionary,
 * and optionally creates sys_choice records for choice fields.
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord, getTableRecords } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveTableToName, TableResolutionError } from "@utils/tableResolver.js";
import {
	resolveFieldType,
	validateFieldDefinition,
	getDefaultMaxLength,
	validateFieldName
} from "@utils/fieldTypeResolver.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Choice definition for choice fields
 */
interface ChoiceDefinition {
	label: string;
	value: string;
	sequence?: number;
	inactive?: boolean;
}

/**
 * Column/field definition used by both create_field and create_table
 */
export interface FieldDefinition {
	name: string;
	type: string;
	label?: string;
	mandatory?: boolean;
	display?: boolean;
	read_only?: boolean;
	unique?: boolean;
	max_length?: number;
	default_value?: string;
	reference?: string;
	reference_qual?: string;
	choices?: ChoiceDefinition[];
	choice_type?: number;
	attributes?: string;
}

/**
 * Tool definition for creating a field on a table
 */
export const createFieldTool: Tool = {
	name: "create_field",
	description:
		"Create a field on a ServiceNow table by writing directly to sys_dictionary. Optionally creates sys_choice records for choice fields. " +
		"Works on any table regardless of app lifecycle state. Preferred for adding fields independently. ",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "Table name, label, or sys_id to add the field to"
			},
			name: {
				type: "string",
				description: "Field name (column name, max 80 characters)"
			},
			type: {
				type: "string",
				description:
					"Field type. Accepts aliases (e.g. 'string', 'int', 'boolean', 'reference', 'choice', 'date', 'datetime', 'html', 'journal', 'phone', 'duration') or exact sys_glide_object names"
			},
			label: {
				type: "string",
				description:
					"Display label for the field. Defaults to the field name if not provided"
			},
			mandatory: {
				type: "boolean",
				description: "Whether the field is mandatory (default: false)",
				default: false
			},
			display: {
				type: "boolean",
				description: "Whether this is the display field for the table (default: false)",
				default: false
			},
			read_only: {
				type: "boolean",
				description: "Whether the field is read-only (default: false)",
				default: false
			},
			unique: {
				type: "boolean",
				description: "Whether the field value must be unique (default: false)",
				default: false
			},
			max_length: {
				type: "number",
				description:
					"Maximum length of the field value. Defaults to 40 for string type if not specified"
			},
			default_value: {
				type: "string",
				description: "Default value for the field"
			},
			reference: {
				type: "string",
				description:
					"Reference table (required for reference type fields). Accepts table name, label, or sys_id"
			},
			reference_qual: {
				type: "string",
				description: "Reference qualifier query to filter reference field options"
			},
			choices: {
				type: "array",
				description: "Array of choice options for choice-type fields",
				items: {
					type: "object",
					properties: {
						label: { type: "string", description: "Display label for the choice" },
						value: { type: "string", description: "Value stored in the database" },
						sequence: {
							type: "number",
							description: "Sort order for the choice (default: auto-incremented)"
						},
						inactive: {
							type: "boolean",
							description: "Whether the choice is inactive (default: false)"
						}
					},
					required: ["label", "value"]
				}
			},
			choice_type: {
				type: "number",
				description:
					"Choice type: 0=none, 1=dropdown (with none), 3=suggestion. Auto-set to 1 if choices are provided"
			},
			attributes: {
				type: "string",
				description: "Field attributes string (e.g. 'edge_encryption_enabled=true')"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "name", "type"]
	}
};

/**
 * Creates a field on a table and optionally creates choice records.
 * Shared helper used by both create_field and create_table tools.
 *
 * @param tableName - Resolved table name
 * @param fieldDef - Field definition
 * @param scopeSysId - sys_id of the scope to assign the field to
 * @returns Result object with field sys_id and choice results
 */
export async function createFieldOnTable(
	tableName: string,
	fieldDef: FieldDefinition,
	scopeSysId?: string,
	instanceUrl?: string
): Promise<{
	success: boolean;
	fieldSysId?: string;
	actualFieldName?: string;
	choices?: any[];
	error?: string;
}> {
	// Validate field name format
	const nameValidation = validateFieldName(fieldDef.name);
	if (!nameValidation.isValid) {
		return { success: false, error: nameValidation.error };
	}

	// Resolve the field type alias
	const resolvedType = resolveFieldType(fieldDef.type);

	// Validate the field definition
	const validation = validateFieldDefinition(resolvedType, fieldDef);
	if (!validation.isValid) {
		return { success: false, error: validation.error };
	}

	// Check for duplicate field
	try {
		const existing = await getTableRecords(
			"sys_dictionary",
			{
				sysparm_query: `name=${tableName}^element=${fieldDef.name}`,
				sysparm_fields: "sys_id,element,column_label",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
		if (Array.isArray(existing) && existing.length > 0) {
			return {
				success: false,
				error: `Field '${fieldDef.name}' already exists on table '${tableName}' (sys_id: ${existing[0].sys_id}, label: '${existing[0].column_label}')`
			};
		}
	} catch (error) {
		logger.warn("Could not check for duplicate field, proceeding", {
			table: tableName,
			field: fieldDef.name,
			error: error instanceof Error ? error.message : String(error)
		});
	}

	// Resolve max_length
	const maxLength = fieldDef.max_length ?? getDefaultMaxLength(resolvedType);

	// Resolve reference table if provided
	let referenceTableName: string | undefined;
	if (fieldDef.reference) {
		try {
			const resolved = await resolveTableToName(fieldDef.reference, instanceUrl);
			if (!resolved) {
				return {
					success: false,
					error: `Could not resolve reference table '${fieldDef.reference}'`
				};
			}
			referenceTableName = resolved;
		} catch (error) {
			return {
				success: false,
				error: `Failed to resolve reference table '${fieldDef.reference}': ${error instanceof Error ? error.message : String(error)}`
			};
		}
	}

	// Determine choice type
	const choiceType =
		fieldDef.choice_type ?? (fieldDef.choices && fieldDef.choices.length > 0 ? 1 : undefined);

	// Build sys_dictionary record
	const dictionaryRecord: Record<string, any> = {
		name: tableName,
		element: fieldDef.name,
		column_label: fieldDef.label || fieldDef.name,
		internal_type: resolvedType,
		mandatory: fieldDef.mandatory ?? false,
		display: fieldDef.display ?? false,
		read_only: fieldDef.read_only ?? false,
		unique: fieldDef.unique ?? false
	};

	if (maxLength !== undefined) {
		dictionaryRecord.max_length = maxLength;
	}
	if (fieldDef.default_value !== undefined) {
		dictionaryRecord.default_value = fieldDef.default_value;
	}
	if (referenceTableName) {
		dictionaryRecord.reference = referenceTableName;
	}
	if (fieldDef.reference_qual) {
		dictionaryRecord.reference_qual = fieldDef.reference_qual;
	}
	if (choiceType !== undefined) {
		dictionaryRecord.choice = choiceType;
	}
	if (fieldDef.attributes) {
		dictionaryRecord.attributes = fieldDef.attributes;
	}
	if (scopeSysId) {
		dictionaryRecord.sys_scope = scopeSysId;
	}

	try {
		logger.info("Creating field on table", {
			table: tableName,
			field: fieldDef.name,
			type: resolvedType
		});

		const fieldResult = await createTableRecord(
			"sys_dictionary",
			dictionaryRecord,
			undefined,
			false,
			instanceUrl
		);
		const fieldSysId = fieldResult?.sys_id;
		// Use the actual element name from the API response (includes scope prefix like "u_")
		const actualFieldName = fieldResult?.element || fieldDef.name;

		logger.info("Field created successfully", {
			table: tableName,
			field: actualFieldName,
			fieldSysId
		});

		// Create choice records if provided
		let choiceResults: any[] = [];
		if (fieldDef.choices && fieldDef.choices.length > 0) {
			choiceResults = await createChoiceRecords(
				tableName,
				actualFieldName,
				fieldDef.choices,
				scopeSysId,
				instanceUrl
			);
		}

		return {
			success: true,
			fieldSysId,
			actualFieldName,
			choices: choiceResults.length > 0 ? choiceResults : undefined
		};
	} catch (error) {
		const errorMsg = error instanceof Error ? error.message : String(error);
		logger.error("Failed to create field", {
			table: tableName,
			field: fieldDef.name,
			error: errorMsg
		});
		return { success: false, error: errorMsg };
	}
}

/**
 * Creates sys_choice records for a choice field
 */
async function createChoiceRecords(
	tableName: string,
	fieldName: string,
	choices: ChoiceDefinition[],
	scopeSysId?: string,
	instanceUrl?: string
): Promise<any[]> {
	const results: any[] = [];

	for (let i = 0; i < choices.length; i++) {
		const choice = choices[i];

		const choiceRecord: Record<string, any> = {
			name: tableName,
			element: fieldName,
			value: choice.value,
			label: choice.label,
			language: "en",
			sequence: choice.sequence ?? (i + 1) * 100,
			inactive: choice.inactive ?? false
		};

		if (scopeSysId) {
			choiceRecord.sys_scope = scopeSysId;
		}

		try {
			const result = await createTableRecord(
				"sys_choice",
				choiceRecord,
				undefined,
				false,
				instanceUrl
			);
			results.push({
				success: true,
				value: choice.value,
				label: choice.label,
				sys_id: result?.sys_id
			});
			logger.debug("Choice record created", {
				table: tableName,
				field: fieldName,
				value: choice.value
			});
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			logger.error("Failed to create choice record", {
				table: tableName,
				field: fieldName,
				value: choice.value,
				error: errorMsg
			});
			results.push({
				success: false,
				value: choice.value,
				label: choice.label,
				error: errorMsg
			});
		}
	}

	return results;
}

/**
 * Handle the create_field tool
 */
export async function handleCreateField(args: {
	table: string;
	name: string;
	type: string;
	label?: string;
	mandatory?: boolean;
	display?: boolean;
	read_only?: boolean;
	unique?: boolean;
	max_length?: number;
	default_value?: string;
	reference?: string;
	reference_qual?: string;
	choices?: ChoiceDefinition[];
	choice_type?: number;
	attributes?: string;
	instanceUrl?: string;
}) {
	const { table, instanceUrl, ...fieldDef } = args;

	logger.info("Handling create_field request", { table, field: fieldDef.name });

	try {
		// Resolve the table name
		const resolvedTable = await resolveTableToName(table, instanceUrl);
		if (!resolvedTable) {
			return createToolResponse(null, `Could not resolve table '${table}'`);
		}

		// Look up the table's sys_scope from sys_db_object to inherit scope
		let scopeSysId: string | undefined;
		try {
			const tableRecords = await getTableRecords(
				"sys_db_object",
				{
					sysparm_query: `name=${resolvedTable}`,
					sysparm_fields: "sys_id,sys_scope,name",
					sysparm_limit: "1"
				},
				false,
				instanceUrl
			);

			if (Array.isArray(tableRecords) && tableRecords.length > 0) {
				scopeSysId = tableRecords[0].sys_scope?.value ?? tableRecords[0].sys_scope;
			}
		} catch (error) {
			logger.warn("Could not look up table scope, proceeding without scope", {
				table: resolvedTable,
				error: error instanceof Error ? error.message : String(error)
			});
		}

		// Create the field
		const result = await createFieldOnTable(resolvedTable, fieldDef, scopeSysId, instanceUrl);

		if (!result.success) {
			return createToolResponse(null, result.error);
		}

		return createToolResponse({
			success: true,
			table: resolvedTable,
			field: result.actualFieldName || fieldDef.name,
			type: resolveFieldType(fieldDef.type),
			fieldSysId: result.fieldSysId,
			choices: result.choices,
			scopeInherited: scopeSysId ? true : false
		});
	} catch (error) {
		if (error instanceof TableResolutionError) {
			return createToolResponse(
				null,
				`Could not resolve table '${error.tableInfo}': ${error.message}`
			);
		}
		logger.error("Failed to create field", { table, field: fieldDef.name, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createFieldEntry = defineTool({
	definition: createFieldTool,
	handle: handleCreateField,
	telemetry: { kind: "table", arg: "table" },
	mutates: true
});
