/**
 * Get SP Widgets Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { buildListParams, formatListResponse } from "@utils/pagination.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getSpWidgetsTool: Tool = {
	name: "get_sp_widgets",
	description:
		"List or search Service Portal widgets. Supports filtering by name, category, and custom query.",
	inputSchema: {
		type: "object",
		properties: {
			query: {
				type: "string",
				description: "ServiceNow encoded query string to filter widgets"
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
			name: {
				type: "string",
				description: "Filter by widget name (CONTAINS match)"
			},
			category: {
				type: "string",
				description: "Filter by widget category"
			},
			fields: {
				type: "string",
				description:
					"Comma-separated list of fields to return (default: sys_id,name,id,description,category)"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleGetSpWidgets(args: {
	query?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	name?: string;
	category?: string;
	fields?: string;
	instanceUrl?: string;
}) {
	const {
		query,
		limit = 20,
		offset = 0,
		order_by,
		order_dir = "asc",
		name,
		category,
		fields,
		instanceUrl
	} = args;
	logger.info("Getting SP widgets", {
		query,
		limit,
		offset,
		order_by,
		order_dir,
		name,
		category
	});

	try {
		const queryParts: string[] = [];
		if (query) queryParts.push(query);
		if (name) queryParts.push(`nameLIKE${name}`);
		if (category) queryParts.push(`category=${category}`);

		const { params, page } = buildListParams({
			query: queryParts.join("^"),
			fields: fields?.trim() || "sys_id,name,id,description,category",
			offset,
			limit,
			order_by,
			order_dir
		});

		const data = await getTableRecords("sp_widget", params, false, instanceUrl);
		return { content: [{ type: "text", text: formatListResponse(data, page) }] };
	} catch (error) {
		logger.error("Failed to get SP widgets", { error });
		return {
			content: [
				{ type: "text", text: error instanceof Error ? error.message : String(error) }
			],
			isError: true
		};
	}
}

export const getSpWidgetsEntry = defineTool({
	definition: getSpWidgetsTool,
	handle: handleGetSpWidgets,
	telemetry: { kind: "fixed", key: "widget" }
});
