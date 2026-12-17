/**
 * Deactivate Widget Instance Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { updateTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const deactivateWidgetInstanceTool: Tool = {
	name: "deactivate_widget_instance",
	description:
		"Deactivate a widget instance on a Service Portal page (sets active to false without deleting it).",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Widget instance sys_id to deactivate" },
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id"]
	}
};

export async function handleDeactivateWidgetInstance(args: {
	sys_id: string;
	instanceUrl?: string;
}) {
	const { sys_id, instanceUrl } = args;
	logger.info("Deactivating widget instance", { sys_id });

	try {
		const result = await updateTableRecord(
			"sp_instance",
			sys_id,
			{ active: "false" },
			false,
			instanceUrl
		);
		return createToolResponse({
			success: true,
			message: `Widget instance ${sys_id} deactivated`,
			record: result
		});
	} catch (error) {
		logger.error("Failed to deactivate widget instance", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const deactivateWidgetInstanceEntry = defineTool({
	definition: deactivateWidgetInstanceTool,
	handle: handleDeactivateWidgetInstance,
	telemetry: { kind: "fixed", key: "widget_instance" },
	mutates: true
});
