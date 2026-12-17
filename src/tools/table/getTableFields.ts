/**
 * Get Table Fields Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table fields
 */
export const tableFieldsTool: Tool = {
	name: "get_table_fields",
	description: "Get detailed field information for a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_fields tool
 */
export async function handleGetTableFields(args: { table: string; instanceUrl?: string }) {
	const { table, instanceUrl } = args;
	logger.info("Getting table fields", { table });

	const response = await getTableRecords(
		"sys_dictionary",
		{
			sysparm_query: `name=${table}`,
			sysparm_fields:
				"element,column_label,internal_type,max_length,reference,mandatory,read_only"
		},
		true,
		instanceUrl
	);
	const fields = response.result;

	const formattedFields = fields.map((field: any) => ({
		name: field.element,
		label: field.column_label,
		type: field.internal_type,
		maxLength: field.max_length,
		reference: field.reference,
		mandatory: field.mandatory === "true",
		readOnly: field.read_only === "true"
	}));

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(formattedFields, null, 2)
			}
		]
	};
}

export const getTableFieldsEntry = defineTool({
	definition: tableFieldsTool,
	handle: handleGetTableFields,
	telemetry: { kind: "table", arg: "table" }
});
