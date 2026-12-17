/**
 * Update SP Widget Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { updateTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const updateSpWidgetTool: Tool = {
	name: "update_sp_widget",
	description: "Update an existing Service Portal widget by sys_id.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Widget sys_id" },
			data: {
				type: "object",
				description:
					"Fields to update (e.g., template, css, client_script, script, name, description)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id", "data"]
	}
};

export async function handleUpdateSpWidget(args: {
	sys_id: string;
	data: Record<string, any>;
	instanceUrl?: string;
}) {
	const { sys_id, data, instanceUrl } = args;
	logger.info("Updating SP widget", { sys_id });

	try {
		const result = await updateTableRecord("sp_widget", sys_id, data, false, instanceUrl);
		return createToolResponse({ success: true, record: result });
	} catch (error) {
		logger.error("Failed to update SP widget", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const updateSpWidgetEntry = defineTool({
	definition: updateSpWidgetTool,
	handle: handleUpdateSpWidget,
	telemetry: { kind: "fixed", key: "widget" },
	mutates: true
});
