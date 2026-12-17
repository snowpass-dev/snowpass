/**
 * Get Page Layout Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getPageLayoutTool: Tool = {
	name: "get_page_layout",
	description:
		"Fetch the full layout hierarchy of a Service Portal page: containers → rows → columns → widget instances. Returns a nested tree sorted by order at each level.",
	inputSchema: {
		type: "object",
		properties: {
			page_sys_id: { type: "string", description: "sys_id of the sp_page" },
			include_widget_details: {
				type: "boolean",
				description:
					"Whether to include full widget details for each instance (default: false)",
				default: false
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["page_sys_id"]
	}
};

interface LayoutInstance {
	sys_id: string;
	sp_widget: string;
	title: string;
	order: string;
	active: string;
	widget_parameters?: string;
	css?: string;
	widget?: any;
	[key: string]: any;
}

interface LayoutColumn {
	sys_id: string;
	order: string;
	size: string;
	size_sm?: string;
	size_lg?: string;
	instances: LayoutInstance[];
	[key: string]: any;
}

interface LayoutRow {
	sys_id: string;
	order: string;
	columns: LayoutColumn[];
	[key: string]: any;
}

interface LayoutContainer {
	sys_id: string;
	order: string;
	width: string;
	rows: LayoutRow[];
	[key: string]: any;
}

function sortByOrder(a: { order: string }, b: { order: string }): number {
	return parseInt(a.order || "0", 10) - parseInt(b.order || "0", 10);
}

export async function handleGetPageLayout(args: {
	page_sys_id: string;
	include_widget_details?: boolean;
	instanceUrl?: string;
}) {
	const { page_sys_id, include_widget_details = false, instanceUrl } = args;
	logger.info("Getting page layout", { page_sys_id, include_widget_details });

	try {
		const containers = (await getTableRecords(
			"sp_container",
			{
				sysparm_query: `sp_page=${page_sys_id}`,
				sysparm_fields: "sys_id,order,width,css_class,background_color"
			},
			false,
			instanceUrl
		)) as any[];

		if (!containers || containers.length === 0) {
			return createToolResponse({
				page_sys_id,
				containers: [],
				message: "Page has no containers"
			});
		}

		const containerIds = containers.map((c: any) => c.sys_id).join(",");

		const rows = (await getTableRecords(
			"sp_row",
			{
				sysparm_query: `sp_containerIN${containerIds}`,
				sysparm_fields: "sys_id,sp_container,order"
			},
			false,
			instanceUrl
		)) as any[];

		let columns: any[] = [];
		if (rows && rows.length > 0) {
			const rowIds = rows.map((r: any) => r.sys_id).join(",");
			columns = (await getTableRecords(
				"sp_column",
				{
					sysparm_query: `sp_rowIN${rowIds}`,
					sysparm_fields: "sys_id,sp_row,order,size,size_sm,size_lg"
				},
				false,
				instanceUrl
			)) as any[];
		}

		let instances: any[] = [];
		if (columns && columns.length > 0) {
			const columnIds = columns.map((c: any) => c.sys_id).join(",");
			instances = (await getTableRecords(
				"sp_instance",
				{
					sysparm_query: `sp_columnIN${columnIds}`,
					sysparm_fields:
						"sys_id,sp_column,sp_widget,title,order,active,widget_parameters,css"
				},
				false,
				instanceUrl
			)) as any[];
		}

		let widgetMap: Map<string, any> | undefined;
		if (include_widget_details && instances && instances.length > 0) {
			const widgetIds = [
				...new Set(
					instances
						.map((i: any) => {
							const w = i.sp_widget;
							return typeof w === "object" ? w.value : w;
						})
						.filter(Boolean)
				)
			].join(",");
			if (widgetIds) {
				const widgets = (await getTableRecords(
					"sp_widget",
					{
						sysparm_query: `sys_idIN${widgetIds}`,
						sysparm_fields: "sys_id,name,id,description,category"
					},
					false,
					instanceUrl
				)) as any[];
				widgetMap = new Map(widgets.map((w: any) => [w.sys_id, w]));
			}
		}

		// Build nested tree
		// Index instances by column
		const instancesByColumn = new Map<string, LayoutInstance[]>();
		for (const inst of instances || []) {
			const colId =
				typeof inst.sp_column === "object" ? inst.sp_column.value : inst.sp_column;
			if (!instancesByColumn.has(colId)) {
				instancesByColumn.set(colId, []);
			}
			const instanceEntry: LayoutInstance = { ...inst };
			if (widgetMap) {
				const widgetId =
					typeof inst.sp_widget === "object" ? inst.sp_widget.value : inst.sp_widget;
				instanceEntry.widget = widgetMap.get(widgetId) || null;
			}
			instancesByColumn.get(colId)!.push(instanceEntry);
		}

		// Index columns by row
		const columnsByRow = new Map<string, LayoutColumn[]>();
		for (const col of columns || []) {
			const rowId = typeof col.sp_row === "object" ? col.sp_row.value : col.sp_row;
			if (!columnsByRow.has(rowId)) {
				columnsByRow.set(rowId, []);
			}
			columnsByRow.get(rowId)!.push({
				...col,
				instances: (instancesByColumn.get(col.sys_id) || []).sort(sortByOrder)
			});
		}

		// Index rows by container
		const rowsByContainer = new Map<string, LayoutRow[]>();
		for (const row of rows || []) {
			const containerId =
				typeof row.sp_container === "object" ? row.sp_container.value : row.sp_container;
			if (!rowsByContainer.has(containerId)) {
				rowsByContainer.set(containerId, []);
			}
			rowsByContainer.get(containerId)!.push({
				...row,
				columns: (columnsByRow.get(row.sys_id) || []).sort(sortByOrder)
			});
		}

		// Build final tree
		const layout: LayoutContainer[] = containers
			.map((container: any) => ({
				...container,
				rows: (rowsByContainer.get(container.sys_id) || []).sort(sortByOrder)
			}))
			.sort(sortByOrder);

		return createToolResponse({ page_sys_id, containers: layout });
	} catch (error) {
		logger.error("Failed to get page layout", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const getPageLayoutEntry = defineTool({
	definition: getPageLayoutTool,
	handle: handleGetPageLayout,
	telemetry: { kind: "fixed", key: "widget_instance" }
});
