/**
 * Get Mandatory Fields Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getMandatoryFields } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for planning a write payload against mandatory fields
 */
export const getMandatoryFieldsTool: Tool = {
	name: "get_mandatory_fields",
	description:
		"List the fields a table requires, for planning a create or update payload. Two sources are reported separately: dictionary-mandatory fields, required for every write, and data-policy-mandatory fields, which only apply when the policy's condition matches the record being written (see applies_when). Use this before calling create_table_record or update_table_record to build a complete payload; create_table_record already performs this preflight at write time, so this tool is for planning rather than a substitute for handling the write error.",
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
 * Handle the get_mandatory_fields tool
 */
export async function handleGetMandatoryFields(args: { table: string; instanceUrl?: string }) {
	const { table, instanceUrl } = args;
	logger.info("Getting mandatory fields", { table });

	const mandatoryFields = await getMandatoryFields(table, instanceUrl);

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(mandatoryFields, null, 2)
			}
		]
	};
}

export const getMandatoryFieldsEntry = defineTool({
	definition: getMandatoryFieldsTool,
	handle: handleGetMandatoryFields,
	telemetry: { kind: "table", arg: "table" }
});
