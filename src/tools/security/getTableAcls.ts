/**
 * Get Table ACLs Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { buildListParams, formatListResponse } from "@utils/pagination.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const tableAclsTool: Tool = {
	name: "get_table_acls",
	description: "Get Access Control List (ACL) information for a ServiceNow table",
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
				description: "Field to order results by, e.g. 'sys_updated_on' (optional)",
				nullable: true
			},
			order_dir: {
				type: "string",
				enum: ["asc", "desc"],
				description: "Order direction for order_by (default: 'asc')",
				default: "asc",
				nullable: true
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

export async function handleGetTableAcls(args: {
	table: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	instanceUrl?: string;
}) {
	const { table, limit = 20, offset = 0, order_by, order_dir = "asc", instanceUrl } = args;
	logger.info("Getting table ACLs", { table, limit, offset, order_by, order_dir });

	try {
		const { params, page } = buildListParams({
			query: `name=${table}`,
			fields: "name,operation,type,condition,script,active",
			limit,
			offset,
			order_by,
			order_dir
		});

		const response = await getTableRecords("sys_security_acl", params, true, instanceUrl);
		const acls = response.result;

		const formattedAcls = acls.map((acl: any) => ({
			name: acl.name,
			operation: acl.operation,
			type: acl.type,
			condition: acl.condition,
			hasScript: !!acl.script,
			active: acl.active === "true"
		}));

		return { content: [{ type: "text", text: formatListResponse(formattedAcls, page) }] };
	} catch (error) {
		logger.error("Failed to get table ACLs", { error });
		return {
			content: [
				{ type: "text", text: error instanceof Error ? error.message : String(error) }
			],
			isError: true
		};
	}
}

export const getTableAclsEntry = defineTool({
	definition: tableAclsTool,
	handle: handleGetTableAcls,
	telemetry: { kind: "table", arg: "table" }
});
