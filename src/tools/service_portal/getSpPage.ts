/**
 * Get SP Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getSpPageTool: Tool = {
	name: "get_sp_page",
	description: "Get a single Service Portal page by sys_id or page_id (the 'id' field).",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: { type: "string", description: "Page sys_id" },
			page_id: {
				type: "string",
				description: "Page ID (the 'id' field, e.g., 'index', 'kb_home')"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleGetSpPage(args: {
	sys_id?: string;
	page_id?: string;
	instanceUrl?: string;
}) {
	const { sys_id, page_id, instanceUrl } = args;

	if (!sys_id && !page_id) {
		return createToolResponse(null, "Must provide either sys_id or page_id");
	}

	logger.info("Getting SP page", { sys_id, page_id });

	try {
		let data;

		if (sys_id) {
			data = await getTableRecord("sp_page", sys_id, undefined, false, instanceUrl);
		} else {
			const response = await getTableRecords(
				"sp_page",
				{
					sysparm_query: `id=${page_id}`,
					sysparm_limit: "1"
				},
				true,
				instanceUrl
			);
			data = response.result?.[0] || null;
			if (!data) {
				return createToolResponse(null, `Page not found with page_id: ${page_id}`);
			}
		}

		return createToolResponse(data);
	} catch (error) {
		logger.error("Failed to get SP page", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const getSpPageEntry = defineTool({
	definition: getSpPageTool,
	handle: handleGetSpPage,
	telemetry: { kind: "fixed", key: "page" }
});
