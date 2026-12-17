/**
 * Create Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import {
	createTableRecord,
	getMandatoryFields,
	getTableRecords,
	updateTableRecord,
	type MandatoryField
} from "../../services/index.js";
import { verifyWrite } from "@utils/writeVerify.js";
import { getTableColumns } from "@utils/tableSchema.js";
import { checkWriteValues } from "@utils/valueCheck.js";
import { findUpdateSetCapture } from "@utils/updateSetCapture.js";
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
	description:
		"Create a new record in a ServiceNow table with validation for mandatory fields. " +
		"To make a create safe to retry, pass `match_on` (the fields that identify the record, e.g. ['name']) and `if_exists`: Snowpass looks for a matching record first and errors, reuses it, or updates it instead of creating a duplicate. " +
		"After the write, Snowpass compares what was stored with what you sent; check `verified` in the response (ServiceNow drops unknown fields without an error).",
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
			match_on: {
				type: "array",
				items: { type: "string" },
				description:
					"Fields (present in `data`) that identify an existing record. When set, Snowpass checks for a record with the same values before creating."
			},
			if_exists: {
				type: "string",
				enum: ["error", "skip", "update"],
				default: "error",
				description:
					"What to do when `match_on` finds a record: 'error' (default) stops, 'skip' returns the existing record unchanged, 'update' applies `data` to it."
			},
			skip_value_checks: {
				type: "boolean",
				description:
					"Send choice and reference values without checking them first. By default Snowpass refuses choice values that are not in the list (ServiceNow ignores them silently) and references to records that do not exist (ServiceNow stores them anyway)."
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
 * Look up records whose `match_on` fields equal the values in `data`.
 *
 * Every match field is checked against the schema first: ServiceNow drops a
 * condition on an unknown field, so an unchecked typo would "match" every
 * record in the table.
 */
async function findExisting(
	table: string,
	data: Record<string, any>,
	matchOn: string[],
	instanceUrl?: string
): Promise<{ query: string; matches: any[] } | { error: string }> {
	const missing = matchOn.filter((field) => !(field in data));
	if (missing.length) {
		return { error: `match_on field(s) ${missing.join(", ")} are not in data.` };
	}
	const nonScalar = matchOn.filter(
		(field) => data[field] !== null && typeof data[field] === "object"
	);
	if (nonScalar.length) {
		return { error: `match_on field(s) ${nonScalar.join(", ")} must have plain values.` };
	}
	const columns = await getTableColumns(table, instanceUrl);
	if (!columns) {
		return {
			error: `Could not read the columns of ${table}, so match_on cannot be checked safely. Nothing was created.`
		};
	}
	const unknown = matchOn.filter((field) => !columns.has(field));
	if (unknown.length) {
		return { error: `match_on field(s) ${unknown.join(", ")} are not fields on ${table}.` };
	}
	const query = matchOn
		.map((field) => `${field}=${String(data[field] ?? "").replace(/\^/g, "^^")}`)
		.join("^");
	const matches = await getTableRecords(
		table,
		{
			sysparm_query: query,
			sysparm_fields: ["sys_id", ...matchOn].join(","),
			sysparm_limit: "5"
		},
		false,
		instanceUrl
	);
	return { query, matches: Array.isArray(matches) ? matches : [] };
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
	match_on?: string[];
	if_exists?: "error" | "skip" | "update";
	skip_value_checks?: boolean;
	instanceUrl?: string;
}) {
	let data = args.data;
	const {
		table,
		scope,
		validateMandatoryFields = true,
		dry_run,
		match_on,
		if_exists = "error",
		skip_value_checks,
		instanceUrl
	} = args;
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
			// ServiceNow accepts an unknown scope silently and the record lands
			// in no application, so stop instead of guessing.
			return createToolResponse(
				null,
				`Scope "${scope}" was not found on the instance. Nothing was created. Pass a valid sys_id, scope name or app name.`
			);
		}

		let valueNotes: string[] = [];
		if (!skip_value_checks) {
			const checked = await checkWriteValues(
				data,
				await getTableColumns(resolvedTable!, instanceUrl),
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

		if (match_on && match_on.length > 0) {
			const existing = await findExisting(resolvedTable!, data, match_on, instanceUrl);
			if ("error" in existing) return createToolResponse(null, existing.error);
			if (existing.matches.length > 0) {
				const ids = existing.matches.map((m) => m.sys_id);
				if (if_exists === "error") {
					return createToolResponse(
						null,
						`A record already matches ${existing.query} on ${resolvedTable} (sys_id ${ids.join(", ")}). Nothing was created. Pass if_exists="skip" to reuse it or if_exists="update" to update it.`
					);
				}
				if (if_exists === "skip") {
					return createToolResponse({
						success: true,
						action: "skipped",
						reason: `A record already matches ${existing.query}; nothing was written.`,
						record: existing.matches[0],
						resolvedTable
					});
				}
				if (ids.length > 1) {
					return createToolResponse(
						null,
						`${ids.length} records match ${existing.query} on ${resolvedTable} (sys_id ${ids.join(", ")}); refusing to pick one to update. Narrow match_on.`
					);
				}
				if (dry_run) {
					return createToolResponse({
						action: "dry_run",
						would: "update",
						table: resolvedTable,
						sys_id: ids[0],
						payload: data,
						note: "A matching record exists, so this would update it. Nothing was written."
					});
				}
				const updated = await updateTableRecord(
					resolvedTable!,
					ids[0],
					data,
					false,
					instanceUrl,
					resolvedScope ? { sysparm_transaction_scope: resolvedScope } : {}
				);
				const verification = await verifyWrite({
					table: resolvedTable!,
					sysId: ids[0],
					sent: data,
					saved: updated,
					instanceUrl
				});
				return createToolResponse({
					success: true,
					action: "updated",
					...(valueNotes.length ? { valueNotes } : {}),
					verified: verification.verified,
					...(verification.warning ? { warning: verification.warning } : {}),
					...(!verification.verified || verification.journal.length
						? { verification: { ...verification, warning: undefined } }
						: {}),
					record: updated,
					resolvedTable
				});
			}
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

		// Send a scope only when one was asked for: an explicit scope stops the
		// platform from choosing the record's own scope.
		const params: Record<string, string> = resolvedScope
			? { sysparm_transaction_scope: resolvedScope }
			: {};

		// Make the POST request to create the record
		const result = await createTableRecord(resolvedTable!, data, params, false, instanceUrl);
		const verification = await verifyWrite({
			table: resolvedTable!,
			sysId: result?.sys_id ?? "",
			sent: data,
			saved: result,
			instanceUrl
		});

		const capture = await findUpdateSetCapture({
			saved: result,
			columns: await getTableColumns(resolvedTable!, instanceUrl),
			expectedScope: resolvedScope ? { sysId: resolvedScope } : null,
			instanceUrl
		});

		return createToolResponse({
			success: true,
			...(match_on && match_on.length > 0 ? { action: "created" } : {}),
			...(capture ? { capturedIn: capture } : {}),
			...(valueNotes.length ? { valueNotes } : {}),
			verified: verification.verified,
			...(verification.warning ? { warning: verification.warning } : {}),
			...(!verification.verified || verification.journal.length
				? { verification: { ...verification, warning: undefined } }
				: {}),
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
