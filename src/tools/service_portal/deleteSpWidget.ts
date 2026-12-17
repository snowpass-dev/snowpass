/**
 * Delete SP Widget Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { deleteTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const deleteSpWidgetTool: Tool = {
	name: "delete_sp_widget",
	description: "Delete a Service Portal widget by sys_id.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Widget sys_id to delete" },
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id"]
	}
};

export async function handleDeleteSpWidget(args: { sys_id: string; instanceUrl?: string }) {
	const { sys_id, instanceUrl } = args;
	logger.info("Deleting SP widget", { sys_id });

	try {
		await deleteTableRecord("sp_widget", sys_id, false, instanceUrl);
		return createToolResponse({ success: true, message: `Widget ${sys_id} deleted` });
	} catch (error) {
		logger.error("Failed to delete SP widget", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const deleteSpWidgetEntry = defineTool({
	definition: deleteSpWidgetTool,
	handle: handleDeleteSpWidget,
	telemetry: { kind: "fixed", key: "widget" },
	mutates: true
});
