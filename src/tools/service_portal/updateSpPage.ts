/**
 * Update SP Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { updateTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const updateSpPageTool: Tool = {
	name: "update_sp_page",
	description: "Update an existing Service Portal page by sys_id.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Page sys_id" },
			data: {
				type: "object",
				description: "Fields to update (e.g., title, css, short_description, public, draft)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id", "data"]
	}
};

export async function handleUpdateSpPage(args: {
	sys_id: string;
	data: Record<string, any>;
	instanceUrl?: string;
}) {
	const { sys_id, data, instanceUrl } = args;
	logger.info("Updating SP page", { sys_id });

	try {
		const result = await updateTableRecord("sp_page", sys_id, data, false, instanceUrl);
		return createToolResponse({ success: true, record: result });
	} catch (error) {
		logger.error("Failed to update SP page", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const updateSpPageEntry = defineTool({
	definition: updateSpPageTool,
	handle: handleUpdateSpPage,
	telemetry: { kind: "fixed", key: "page" },
	mutates: true
});
