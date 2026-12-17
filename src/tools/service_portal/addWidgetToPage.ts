/**
 * Add Widget to Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const addWidgetToPageTool: Tool = {
	name: "add_widget_to_page",
	description:
		"Add a widget to a Service Portal page by creating the container/row/column/instance hierarchy. If column_sys_id is provided, skips hierarchy creation and places the widget directly in the existing column.",
	inputSchema: {
		type: "object",
		properties: {
			page_sys_id: { type: "string", description: "sys_id of the sp_page" },
			widget_sys_id: { type: "string", description: "sys_id of the sp_widget" },
			column_sys_id: {
				type: "string",
				description:
					"Optional: place widget into an existing column, skipping container/row/column creation"
			},
			container_order: {
				type: "number",
				description: "Order of the container on the page (default: 0)",
				default: 0
			},
			container_width: {
				type: "string",
				description:
					"Container width class: 'container' (fixed) or 'container-fluid' (full-width). Default: 'container'",
				default: "container"
			},
			column_size: {
				type: "number",
				description: "Bootstrap md column size 1-12 (default: 12)",
				default: 12
			},
			column_size_sm: {
				type: "number",
				description: "Bootstrap sm column size 1-12"
			},
			column_size_lg: {
				type: "number",
				description: "Bootstrap lg column size 1-12"
			},
			instance_title: {
				type: "string",
				description: "Title for the widget instance"
			},
			instance_order: {
				type: "number",
				description: "Order of the instance within the column (default: 0)",
				default: 0
			},
			widget_parameters: {
				type: "string",
				description: "JSON string of widget instance parameters/options"
			},
			css: {
				type: "string",
				description: "Custom CSS for the widget instance"
			},
			active: {
				type: "boolean",
				description: "Whether the instance is active (default: true)",
				default: true
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["page_sys_id", "widget_sys_id"]
	}
};

export async function handleAddWidgetToPage(args: {
	page_sys_id: string;
	widget_sys_id: string;
	column_sys_id?: string;
	container_order?: number;
	container_width?: string;
	column_size?: number;
	column_size_sm?: number;
	column_size_lg?: number;
	instance_title?: string;
	instance_order?: number;
	widget_parameters?: string;
	css?: string;
	active?: boolean;
	instanceUrl?: string;
}) {
	const {
		page_sys_id,
		widget_sys_id,
		column_sys_id,
		container_order = 0,
		container_width = "container",
		column_size = 12,
		column_size_sm,
		column_size_lg,
		instance_title,
		instance_order = 0,
		widget_parameters,
		css,
		active = true,
		instanceUrl
	} = args;

	logger.info("Adding widget to page", { page_sys_id, widget_sys_id, column_sys_id });

	const createdRecords: Record<string, string> = {};

	try {
		let targetColumnSysId = column_sys_id;

		if (!targetColumnSysId) {
			const containerResult = await createTableRecord(
				"sp_container",
				{
					sp_page: page_sys_id,
					order: String(container_order),
					width: container_width
				},
				undefined,
				false,
				instanceUrl
			);
			createdRecords.container_sys_id = containerResult.sys_id;
			logger.debug("Created container", { sys_id: containerResult.sys_id });

			const rowResult = await createTableRecord(
				"sp_row",
				{
					sp_container: containerResult.sys_id,
					order: "0"
				},
				undefined,
				false,
				instanceUrl
			);
			createdRecords.row_sys_id = rowResult.sys_id;
			logger.debug("Created row", { sys_id: rowResult.sys_id });

			const columnData: Record<string, any> = {
				sp_row: rowResult.sys_id,
				order: "0",
				size: String(column_size)
			};
			if (column_size_sm !== undefined) columnData.size_sm = String(column_size_sm);
			if (column_size_lg !== undefined) columnData.size_lg = String(column_size_lg);

			const columnResult = await createTableRecord(
				"sp_column",
				columnData,
				undefined,
				false,
				instanceUrl
			);
			createdRecords.column_sys_id = columnResult.sys_id;
			targetColumnSysId = columnResult.sys_id;
			logger.debug("Created column", { sys_id: columnResult.sys_id });
		}

		const instanceData: Record<string, any> = {
			sp_widget: widget_sys_id,
			sp_column: targetColumnSysId,
			order: String(instance_order),
			active: String(active)
		};
		if (instance_title) instanceData.title = instance_title;
		if (widget_parameters) instanceData.widget_parameters = widget_parameters;
		if (css) instanceData.css = css;

		const instanceResult = await createTableRecord(
			"sp_instance",
			instanceData,
			undefined,
			false,
			instanceUrl
		);
		createdRecords.instance_sys_id = instanceResult.sys_id;
		logger.debug("Created instance", { sys_id: instanceResult.sys_id });

		return createToolResponse({
			success: true,
			message: "Widget added to page successfully",
			created: createdRecords
		});
	} catch (error) {
		logger.error("Failed to add widget to page", { error, createdRecords });
		return createToolResponse(null, {
			error: error instanceof Error ? error.message : String(error),
			partial_created: createdRecords
		} as any);
	}
}

export const addWidgetToPageEntry = defineTool({
	definition: addWidgetToPageTool,
	handle: handleAddWidgetToPage,
	telemetry: { kind: "fixed", key: "widget_instance" },
	mutates: true
});
