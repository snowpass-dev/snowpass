/**
 * Create Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import {
	createTableRecord,
	getMandatoryFields,
	type MandatoryField
} from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScopeToSysId } from "@utils/scopeResolver.js";
import { resolveTableToName, TableResolutionError } from "@utils/tableResolver.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for creating a table record
 */
export const createTableRecordTool: Tool = {
	name: "create_table_record",
	description: "Create a new record in a ServiceNow table with validation for mandatory fields",
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			data: { type: "object", description: "Record data to create" },
			scope: {
				type: "string",
				description: "Optional scope for the record"
			},
			validateMandatoryFields: {
				type: "boolean",
				description: "Whether to validate mandatory fields before creation",
				default: true
			},
			dry_run: {
				type: "boolean",
				description: "Preview the record that would be created without writing anything."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "data"]
	}
};

/**
 * Validate that all mandatory fields are provided in the data
 * @param data - The record data to validate
 * @param mandatoryFields - Dictionary-mandatory and data-policy-mandatory fields
 * @returns Object with validation result and missing fields
 */
function validateData(
	data: Record<string, any>,
	mandatoryFields: MandatoryField[]
): {
	valid: boolean;
	missingFields: string[];
} {
	const missingFields = mandatoryFields
		.filter((field) => {
			// Skip system fields that are auto-generated
			if (field.field.startsWith("sys_")) {
				return false;
			}

			// Check if the field is missing in the data
			return (
				data[field.field] === undefined ||
				data[field.field] === null ||
				data[field.field] === ""
			);
		})
		.map((field) => {
			const description = `${field.label || field.field} (${field.field})`;
			return field.source === "data_policy" && field.policy
				? `${description} [policy: ${field.policy}]`
				: description;
		});

	return {
		valid: missingFields.length === 0,
		missingFields
	};
}

/**
 * Handle the create_table_record tool
 */
export async function handleCreateTableRecord(args: {
	table: string;
	data: Record<string, any>;
	scope?: string;
	validateMandatoryFields?: boolean;
	dry_run?: boolean;
	instanceUrl?: string;
}) {
	const { table, data, scope, validateMandatoryFields = true, dry_run, instanceUrl } = args;
	logger.info("Creating table record", { table, validateMandatoryFields });

	try {
		// Resolve the table to a valid table name
		const resolvedTable = await resolveTableToName(table, instanceUrl);

		// Use resolved table name for all subsequent operations
		logger.debug("Using resolved table name", { originalTable: table, resolvedTable });

		// Validate mandatory fields if enabled
		if (validateMandatoryFields) {
			const { dictionary, data_policy } = await getMandatoryFields(
				resolvedTable!,
				instanceUrl
			);
			const validation = validateData(data, [...dictionary, ...data_policy]);

			if (!validation.valid) {
				const errorMessage = `Missing mandatory fields: ${validation.missingFields.join(", ")}`;
				logger.warn("Validation failed", {
					table,
					missingFields: validation.missingFields
				});
				return createToolResponse(null, errorMessage);
			}
		}

		// Resolve the scope to a sys_id if provided
		const resolvedScope = scope ? await resolveScopeToSysId(scope, instanceUrl) : "";
		if (scope && !resolvedScope) {
			logger.warn("Could not resolve scope, will proceed without scope", {
				providedScope: scope
			});
		}

		if (dry_run) {
			return createToolResponse({
				action: "dry_run",
				would: "create",
				table: resolvedTable,
				payload: { ...data, ...(resolvedScope ? { sys_scope: resolvedScope } : {}) },
				note: "No record was created. Re-run without dry_run to apply."
			});
		}

		const params: Record<string, string> = {
			sysparm_transaction_scope: resolvedScope || ""
		};

		// Make the POST request to create the record
		const result = await createTableRecord(resolvedTable!, data, params, false, instanceUrl);

		return createToolResponse({
			success: true,
			record: result,
			resolvedTable,
			originalTable: table !== resolvedTable ? table : undefined,
			resolvedScope: resolvedScope || null
		});
	} catch (error) {
		if (error instanceof TableResolutionError) {
			logger.error(`Table resolution failed: ${error.message}`, {
				tableInfo: error.tableInfo
			});
			return createToolResponse(
				null,
				`Could not resolve table '${error.tableInfo}': ${error.message}`
			);
		}
		logger.error("Failed to create table record", { table, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createTableRecordEntry = defineTool({
	definition: createTableRecordTool,
	handle: handleCreateTableRecord,
	telemetry: { kind: "table", arg: "table" },
	mutates: true
});
