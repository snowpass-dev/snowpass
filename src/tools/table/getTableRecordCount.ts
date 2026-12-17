/**
 * Get Table Record Count Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecordCount } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table record count
 */
export const tableRecordCountTool: Tool = {
	name: "get_table_record_count",
	description: "Get the total number of records in a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table"
			},
			query: {
				type: "string",
				description:
					'Optional encoded query to count a subset (e.g. "active=true^priority=1"). Omit to count the whole table.'
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_record_count tool
 */
export async function handleGetTableRecordCount(args: {
	table: string;
	query?: string;
	instanceUrl?: string;
}) {
	const { table, query, instanceUrl } = args;
	logger.info("Getting table record count", { table, query });

	const totalCount = await getTableRecordCount(
		table,
		query ? { sysparm_query: query } : undefined,
		instanceUrl
	);

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify({ count: totalCount }, null, 2)
			}
		]
	};
}

export const getTableRecordCountEntry = defineTool({
	definition: tableRecordCountTool,
	handle: handleGetTableRecordCount,
	telemetry: { kind: "table", arg: "table" }
});
