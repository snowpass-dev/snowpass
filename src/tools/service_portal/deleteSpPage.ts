/**
 * Delete SP Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { deleteTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const deleteSpPageTool: Tool = {
	name: "delete_sp_page",
	description: "Delete a Service Portal page by sys_id.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Page sys_id to delete" },
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id"]
	}
};

export async function handleDeleteSpPage(args: { sys_id: string; instanceUrl?: string }) {
	const { sys_id, instanceUrl } = args;
	logger.info("Deleting SP page", { sys_id });

	try {
		await deleteTableRecord("sp_page", sys_id, false, instanceUrl);
		return createToolResponse({ success: true, message: `Page ${sys_id} deleted` });
	} catch (error) {
		logger.error("Failed to delete SP page", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const deleteSpPageEntry = defineTool({
	definition: deleteSpPageTool,
	handle: handleDeleteSpPage,
	telemetry: { kind: "fixed", key: "page" },
	mutates: true
});
