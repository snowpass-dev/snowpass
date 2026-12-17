/**
 * Get Table Data Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { buildListParams, formatListResponse } from "@utils/pagination.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table data
 */
export const tableDataTool: Tool = {
	name: "get_table_data",
	description:
		"Get records from any table on any ServiceNow instance, with deterministic pagination and ordering: " +
		"`offset`/`limit` (default 20, max 100) plus `order_by` + `order_dir`, and response `meta` " +
		"(`returned`, `offset`, `limit`, `hasMore`, `nextOffset`) telling you how to fetch the next page. " +
		"**USE THIS TOOL whenever the user mentions a specific instance by name** (e.g., 'acme', 'dev123456', 'mycompany-dev', any subdomain of service-now.com) — pass `instanceUrl=https://<instance>.service-now.com`. Works with ANY table, including: incident, change_request, problem, sn_customerservice_case, sys_user, kb_knowledge, sc_request, etc. " +
		"If `instanceUrl` is omitted, falls back to the default instance configured at startup.",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table"
			},
			limit: {
				type: "number",
				description:
					"Maximum number of records to return (default: 20; values above 100 are clamped to 100 and reported in meta.notes)",
				default: 20
			},
			offset: {
				type: "number",
				description: "Number of records to skip for pagination (default: 0)",
				default: 0
			},
			order_by: {
				type: "string",
				description: "Field to order results by, e.g. 'sys_updated_on' (optional)"
			},
			order_dir: {
				type: "string",
				description: "Order direction for order_by (default: 'asc')",
				enum: ["asc", "desc"],
				default: "asc"
			},
			query: {
				type: "string",
				description: "ServiceNow query string to filter records (optional)"
			},
			fields: {
				type: "string",
				description:
					"Comma-separated list of fields to return (optional; use it to shrink oversized responses)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_table_data tool
 */
export async function handleGetTableData(args: {
	table: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	fields?: string;
	instanceUrl?: string;
}) {
	const { table, instanceUrl, ...listArgs } = args;
	logger.info("Getting table data", { table, ...listArgs, instanceUrl });

	const { params, page } = buildListParams(listArgs);
	const data = await getTableRecords(table, params, false, instanceUrl);

	return {
		content: [
			{
				type: "text",
				text: formatListResponse(data, page)
			}
		]
	};
}

export const getTableDataEntry = defineTool({
	definition: tableDataTool,
	handle: handleGetTableData,
	telemetry: { kind: "table", arg: "table" }
});
