/**
 * Get Table Structure Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table structure
 */
export const tableStructureTool: Tool = {
	title: "Table Structure Analyzer from Data",
	name: "get_table_structure_from_data",
	description: "Analyze and infer the structure of a ServiceNow table by examining its records",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table (e.g., incident, sys_user)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_structure_from_data tool
 */
export async function handleGetTableStructure(args: { table: string; instanceUrl?: string }) {
	const { table, instanceUrl } = args;
	logger.info("Getting table structure", { table });

	const response = await getTableRecords(
		"sys_db_object",
		{
			sysparm_query: `name=${table}`,
			sysparm_fields:
				"name,label,number_ref,access,read_access,create_access,alter_access,update_access,delete_access,caller_access,configuration_access,scriptable_table,is_extendable,sys_id,sys_update_name,super_class,sys_class_name,sys_name,sys_package"
		},
		true,
		instanceUrl
	);
	const structure = response.result;

	// Format the response for better readability
	const formattedResponse = Array.isArray(structure) ? structure : [structure];

	const metadata = {
		table,
		count: formattedResponse.length,
		timestamp: new Date().toISOString(),
		data: formattedResponse
	};

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(metadata, null, 2)
			}
		],
		structuredContent: formattedResponse[0]
	};
}

export const getTableStructureFromDataEntry = defineTool({
	definition: tableStructureTool,
	handle: handleGetTableStructure,
	telemetry: { kind: "table", arg: "table" }
});
