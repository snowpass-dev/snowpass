/**
 * Get Table Metadata tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableMetadata } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table metadata for all columns in the field
 */
export const tableMetadataTool: Tool = {
	title: "Table Metadata Extractor",
	name: "get_table_metadata",
	description:
		"Retrieve comprehensive metadata about a ServiceNow table from table definition, including field names, data types and other structural details.",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the table to retrieve metadata for"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_metadata tool
 */
export async function handleGetTableMetadata(args: { table: string; instanceUrl?: string }) {
	const { table, instanceUrl } = args;
	logger.info("Retrieving table metadata using metadata api", { table });

	try {
		const response = await getTableMetadata(table, instanceUrl);
		const metadata = response.result;
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify(metadata, null, 2)
				}
			]
		};
	} catch (error) {
		logger.error(`Failed to retrieve metadata for table ${table}: ${error}`);
		throw error;
	}
}

export const getTableMetadataEntry = defineTool({
	definition: tableMetadataTool,
	handle: handleGetTableMetadata,
	telemetry: { kind: "table", arg: "table" }
});
