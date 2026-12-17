/**
 * Get Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { normalizeFields } from "@utils/pagination.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting a single table record
 */
export const tableRecordTool: Tool = {
	name: "get_table_record",
	description:
		'Fetch a single record from any table on any ServiceNow instance, by sys_id or by name field. **USE THIS TOOL whenever the user mentions a specific instance by name** — pass `instanceUrl=https://<instance>.service-now.com`. Works with any table (incident, change_request, sys_user, etc.). If both sys_id and name are provided, sys_id takes precedence. Pass `fields` (e.g. `fields="number,short_description,state"`) to return only those columns; omit it for the full record.',
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			sys_id: {
				type: "string",
				description: "Record sys_id (prioritized if both sys_id and name are provided)",
				nullable: true
			},
			name: {
				type: "string",
				description: "Value in the record's name field (used if sys_id is not provided)",
				nullable: true
			},
			fields: {
				type: "string",
				description:
					"Comma-separated list of fields to return (optional; omit for the full record). Blank entries and surrounding whitespace are ignored; unknown field names are left out of the result by ServiceNow."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_record tool
 */
export async function handleGetTableRecord(args: {
	table: string;
	sys_id?: string;
	name?: string;
	fields?: string;
	instanceUrl?: string;
}) {
	const { table, sys_id, name, instanceUrl } = args;
	const fields = normalizeFields(args.fields);

	// Validation: Check if neither is provided
	if (!sys_id && !name) {
		return {
			content: [
				{
					type: "text",
					text: "Error: Must provide either sys_id or name to identify the record"
				}
			]
		};
	}

	logger.info("Getting single record", { table, sys_id, name, fields });

	let data;

	// Priority 1: Use sys_id if provided (fastest, most precise)
	if (sys_id) {
		logger.info("Using sys_id for direct record fetch", { table, sys_id });
		// Fast path: ServiceNow REST Table API lets you fetch directly by sys_id
		data = await getTableRecord(
			table,
			sys_id,
			fields ? { sysparm_fields: fields } : undefined,
			false,
			instanceUrl
		);
	}
	// Priority 2: Fall back to name-based query
	else if (name) {
		logger.info("Using name for query-based fetch", { table, name });
		// Fallback: query by name field (uses the table's default display name column)
		const response = await getTableRecords(
			table,
			{
				sysparm_query: `name=${name}`,
				sysparm_limit: "1",
				...(fields ? { sysparm_fields: fields } : {})
			},
			true,
			instanceUrl
		);
		data = response.result;
	}

	return {
		content: [{ type: "text", text: JSON.stringify(data, null, 2) }]
	};
}

export const getTableRecordEntry = defineTool({
	definition: tableRecordTool,
	handle: handleGetTableRecord,
	telemetry: { kind: "table", arg: "table" }
});
