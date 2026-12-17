/**
 * Update Widget Instance Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { updateTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const updateWidgetInstanceTool: Tool = {
	name: "update_widget_instance",
	description:
		"Update a widget instance (sp_instance) properties such as title, order, widget_parameters, css, or active status.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Widget instance sys_id" },
			data: {
				type: "object",
				description:
					"Fields to update (e.g., title, order, widget_parameters, css, active, sp_widget, sp_column)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id", "data"]
	}
};

export async function handleUpdateWidgetInstance(args: {
	sys_id: string;
	data: Record<string, any>;
	instanceUrl?: string;
}) {
	const { sys_id, data, instanceUrl } = args;
	logger.info("Updating widget instance", { sys_id });

	try {
		const result = await updateTableRecord("sp_instance", sys_id, data, false, instanceUrl);
		return createToolResponse({ success: true, record: result });
	} catch (error) {
		logger.error("Failed to update widget instance", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const updateWidgetInstanceEntry = defineTool({
	definition: updateWidgetInstanceTool,
	handle: handleUpdateWidgetInstance,
	telemetry: { kind: "fixed", key: "widget_instance" },
	mutates: true
});
