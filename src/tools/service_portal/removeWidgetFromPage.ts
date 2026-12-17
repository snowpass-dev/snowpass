/**
 * Remove Widget from Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { deleteTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const removeWidgetFromPageTool: Tool = {
	name: "remove_widget_from_page",
	description:
		"Remove a widget instance from a Service Portal page by deleting the sp_instance record.",
	inputSchema: {
		type: "object",
		properties: {
			instance_sys_id: {
				type: "string",
				description: "sys_id of the sp_instance record to delete"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["instance_sys_id"]
	}
};

export async function handleRemoveWidgetFromPage(args: {
	instance_sys_id: string;
	instanceUrl?: string;
}) {
	const { instance_sys_id, instanceUrl } = args;
	logger.info("Removing widget instance from page", { instance_sys_id });

	try {
		await deleteTableRecord("sp_instance", instance_sys_id, false, instanceUrl);
		return createToolResponse({
			success: true,
			message: `Widget instance ${instance_sys_id} removed`
		});
	} catch (error) {
		logger.error("Failed to remove widget from page", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const removeWidgetFromPageEntry = defineTool({
	definition: removeWidgetFromPageTool,
	handle: handleRemoveWidgetFromPage,
	telemetry: { kind: "fixed", key: "widget_instance" },
	mutates: true
});
