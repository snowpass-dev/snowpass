/**
 * Update Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { updateTableRecord, getTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { diffFields } from "@utils/preview.js";
import { verifyWrite } from "@utils/writeVerify.js";
import { checkWriteValues } from "@utils/valueCheck.js";
import { resolveScope } from "@utils/scopeResolver.js";
import { findUpdateSetCapture } from "@utils/updateSetCapture.js";
import { getTableColumns } from "@utils/tableSchema.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

// Interface for field metadata
interface FieldMetadata {
	name: string;
	label: string;
	type: string;
	mandatory: boolean;
	reference?: string;
	max_length?: number;
	default_value?: any;
	[key: string]: any;
}

/**
 * Tool definition for updating a table record
 */
export const updateTableRecordTool: Tool = {
	name: "update_table_record",
	description:
		"Update an existing record in a ServiceNow table. After the write, Snowpass compares what was stored with what you sent, because ServiceNow returns success even when it drops unknown fields or ignores read-only ones. " +
		"Check `verified` in the response: when false, `verification` lists ignored fields, values that were not stored as sent, and journal entries (work_notes, comments) that could not be found.",
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			sys_id: { type: "string", description: "Record sys_id" },
			data: { type: "object", description: "Record data to update" },
			validateMandatoryFields: {
				type: "boolean",
				description: "Whether to validate mandatory fields before updating",
				default: false
			},
			dry_run: {
				type: "boolean",
				description: "Preview the fields that would change without writing anything."
			},
			scope: {
				type: "string",
				description:
					"Application scope to make the write in (sys_id, scope name like x_acme_app, or app name). Send it when changing records of a scoped app; without it the write runs in the session's current scope."
			},
			skip_value_checks: {
				type: "boolean",
				description:
					"Send choice and reference values without checking them first. By default Snowpass refuses choice values that are not in the list (ServiceNow ignores them silently) and references to records that do not exist (ServiceNow stores them anyway)."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "sys_id", "data"]
	}
};

/**
 * Get table fields and identify which ones are mandatory
 * @param table - The ServiceNow table name
 * @returns Array of mandatory field metadata
 */
async function getMandatoryFields(table: string, instanceUrl?: string): Promise<FieldMetadata[]> {
	try {
		const response = await getTableRecords(
			"sys_dictionary",
			{
				sysparm_query: `name=${table}`,
				sysparm_fields:
					"element,column_label,internal_type,max_length,reference,mandatory,read_only,default_value"
			},
			false,
			instanceUrl
		);

		if (!Array.isArray(response)) {
			throw new Error("Failed to get table fields");
		}

		// Format and filter for mandatory fields
		const mandatoryFields = response
			.filter((field) => field.mandatory === "true")
			.map((field) => ({
				name: field.element,
				label: field.column_label,
				type: field.internal_type,
				mandatory: true,
				reference: field.reference,
				max_length: field.max_length,
				default_value: field.default_value,
				read_only: field.read_only === "true"
			}));

		return mandatoryFields;
	} catch (error) {
		logger.error("Failed to get mandatory fields", { table, error });
		throw new Error(
			`Failed to get mandatory fields for table ${table}: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

/**
 * Validate that all mandatory fields are present in the data
 * @param data - The record data to validate
 * @param mandatoryFields - Array of mandatory field metadata
 * @returns Object with validation result and missing fields
 */
function validateData(
	data: Record<string, any>,
	mandatoryFields: FieldMetadata[]
): {
	valid: boolean;
	missingFields: string[];
} {
	const missingFields = mandatoryFields
		.filter((field) => {
			// Skip system fields that are auto-generated
			if (field.name.startsWith("sys_")) {
				return false;
			}

			// Check if the field is missing in the data
			return (
				data[field.name] === undefined ||
				data[field.name] === null ||
				data[field.name] === ""
			);
		})
		.map((field) => `${field.label || field.name} (${field.name})`);

	return {
		valid: missingFields.length === 0,
		missingFields
	};
}

/**
 * Handle the update_table_record tool
 */
export async function handleUpdateTableRecord(args: {
	table: string;
	sys_id: string;
	data: Record<string, any>;
	validateMandatoryFields?: boolean;
	dry_run?: boolean;
	skip_value_checks?: boolean;
	scope?: string;
	instanceUrl?: string;
}) {
	const {
		table,
		sys_id,
		scope,
		validateMandatoryFields = false,
		dry_run,
		skip_value_checks,
		instanceUrl
	} = args;
	let data = args.data;
	logger.info("Updating table record", { table, sys_id, validateMandatoryFields });

	try {
		// Validate mandatory fields if enabled
		if (validateMandatoryFields) {
			const mandatoryFields = await getMandatoryFields(table, instanceUrl);
			const validation = validateData(data, mandatoryFields);

			if (!validation.valid) {
				const errorMessage = `Missing mandatory fields: ${validation.missingFields.join(", ")}`;
				logger.warn("Validation failed", {
					table,
					sys_id,
					missingFields: validation.missingFields
				});
				return createToolResponse(null, errorMessage);
			}
		}

		let resolvedScope: { sysId: string; scope?: string } | null = null;
		if (scope) {
			const found = await resolveScope(scope, instanceUrl);
			if (!found) {
				return createToolResponse(
					null,
					`Scope "${scope}" was not found on the instance. Nothing was written. ServiceNow accepts an unknown scope silently and makes the change in no application, so pass a valid sys_id, scope name or app name.`
				);
			}
			resolvedScope = { sysId: found.sysId, scope: found.scopeString };
		}
		const scopeParams: Record<string, string> = resolvedScope
			? { sysparm_transaction_scope: resolvedScope.sysId }
			: {};

		let valueNotes: string[] = [];
		if (!skip_value_checks) {
			const checked = await checkWriteValues(
				data,
				await getTableColumns(table, instanceUrl),
				instanceUrl
			);
			if (checked.errors.length > 0) {
				return createToolResponse(
					null,
					`Nothing was written. ${checked.errors.join(" ")} Fix the values, or pass skip_value_checks=true to send them unchanged.`
				);
			}
			data = checked.data;
			valueNotes = checked.notes;
		}

		if (dry_run) {
			const current = await getTableRecord(
				table,
				sys_id,
				{ sysparm_fields: Object.keys(data).join(",") },
				undefined,
				instanceUrl
			);
			return createToolResponse({
				action: "dry_run",
				would: "update",
				table,
				sys_id,
				diff: diffFields(current ?? {}, data),
				note: "No record was updated. Re-run without dry_run to apply."
			});
		}

		// Make the PATCH request to update the record
		const result = await updateTableRecord(
			table,
			sys_id,
			data,
			false,
			instanceUrl,
			scopeParams
		);
		const verification = await verifyWrite({
			table,
			sysId: sys_id,
			sent: data,
			saved: result,
			instanceUrl
		});

		const capture = await findUpdateSetCapture({
			saved: result,
			columns: await getTableColumns(table, instanceUrl),
			expectedScope: resolvedScope,
			instanceUrl
		});

		return createToolResponse({
			success: true,
			...(capture ? { capturedIn: capture } : {}),
			verified: verification.verified,
			...(verification.warning ? { warning: verification.warning } : {}),
			...(valueNotes.length ? { valueNotes } : {}),
			...(!verification.verified || verification.journal.length
				? { verification: { ...verification, warning: undefined } }
				: {}),
			record: result
		});
	} catch (error) {
		logger.error("Failed to update table record", { table, sys_id, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const updateTableRecordEntry = defineTool({
	definition: updateTableRecordTool,
	handle: handleUpdateTableRecord,
	telemetry: { kind: "table", arg: "table" },
	mutates: true
});
