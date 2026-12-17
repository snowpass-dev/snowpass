/**
 * Get SP Widget Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getSpWidgetTool: Tool = {
	name: "get_sp_widget",
	description:
		"Get a single Service Portal widget by sys_id, widget_id (the 'id' field), or name. Returns all fields including code.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: {
				type: "string",
				description: "Widget sys_id"
			},
			widget_id: {
				type: "string",
				description: "Widget ID (the 'id' field, e.g., 'widget-cool-clock')"
			},
			name: {
				type: "string",
				description: "Widget name (exact match)"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleGetSpWidget(args: {
	sys_id?: string;
	widget_id?: string;
	name?: string;
	instanceUrl?: string;
}) {
	const { sys_id, widget_id, name, instanceUrl } = args;

	if (!sys_id && !widget_id && !name) {
		return createToolResponse(null, "Must provide at least one of: sys_id, widget_id, or name");
	}

	logger.info("Getting SP widget", { sys_id, widget_id, name });

	try {
		let data;

		if (sys_id) {
			data = await getTableRecord("sp_widget", sys_id, undefined, false, instanceUrl);
		} else {
			const queryField = widget_id ? `id=${widget_id}` : `name=${name}`;
			const response = await getTableRecords(
				"sp_widget",
				{
					sysparm_query: queryField,
					sysparm_limit: "1"
				},
				true,
				instanceUrl
			);
			data = response.result?.[0] || null;
			if (!data) {
				return createToolResponse(
					null,
					`Widget not found with ${widget_id ? "widget_id" : "name"}: ${widget_id || name}`
				);
			}
		}

		return createToolResponse(data);
	} catch (error) {
		logger.error("Failed to get SP widget", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const getSpWidgetEntry = defineTool({
	definition: getSpWidgetTool,
	handle: handleGetSpWidget,
	telemetry: { kind: "fixed", key: "widget" }
});
