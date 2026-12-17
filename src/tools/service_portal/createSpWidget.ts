/**
 * Create SP Widget Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const createSpWidgetTool: Tool = {
	name: "create_sp_widget",
	description:
		"Create a new Service Portal widget with optional template, CSS, client script, server script, and other properties.",
	inputSchema: {
		type: "object",
		properties: {
			name: { type: "string", description: "Widget name (required)" },
			id: { type: "string", description: "Widget ID (URL-friendly identifier)" },
			template: { type: "string", description: "HTML template body" },
			css: { type: "string", description: "Widget CSS/SCSS" },
			client_script: { type: "string", description: "Client-side controller script" },
			script: { type: "string", description: "Server-side script" },
			link: { type: "string", description: "Link function script" },
			description: { type: "string", description: "Widget description" },
			category: { type: "string", description: "Widget category" },
			option_schema: {
				type: "string",
				description: "JSON string defining widget options schema"
			},
			controller_as: {
				type: "string",
				description: "Controller alias (default: 'c')",
				default: "c"
			},
			public: { type: "boolean", description: "Whether the widget is public" },
			data_table: {
				type: "string",
				description: "Data table (default: 'sp_instance')",
				default: "sp_instance"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["name"]
	}
};

export async function handleCreateSpWidget(args: {
	name: string;
	id?: string;
	template?: string;
	css?: string;
	client_script?: string;
	script?: string;
	link?: string;
	description?: string;
	category?: string;
	option_schema?: string;
	controller_as?: string;
	public?: boolean;
	data_table?: string;
	instanceUrl?: string;
}) {
	const { name, controller_as = "c", data_table = "sp_instance", instanceUrl, ...rest } = args;
	logger.info("Creating SP widget", { name });

	try {
		const recordData: Record<string, any> = {
			name,
			controller_as,
			data_table,
			...rest
		};

		if (recordData.public !== undefined) {
			recordData.public = String(recordData.public);
		}

		for (const key of Object.keys(recordData)) {
			if (recordData[key] === undefined) {
				delete recordData[key];
			}
		}

		const result = await createTableRecord(
			"sp_widget",
			recordData,
			undefined,
			false,
			instanceUrl
		);
		return createToolResponse({ success: true, record: result });
	} catch (error) {
		logger.error("Failed to create SP widget", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createSpWidgetEntry = defineTool({
	definition: createSpWidgetTool,
	handle: handleCreateSpWidget,
	telemetry: { kind: "fixed", key: "widget" },
	mutates: true
});
