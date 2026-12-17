/**
 * Preview Update Set Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { previewUpdateSet } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const previewUpdateSetTool: Tool = {
	name: "preview_update_set",
	description:
		"List the updates captured in an update set, with counts by action and by target table (first 200 captured records). " +
		"This previews what the set captured, not a deployment plan: it does not order, batch or validate the changes, and it changes nothing. " +
		"Requires the admin or import_admin role. Read-only.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: {
				type: "string",
				description: "sys_id of the update set to preview (required)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id"]
	}
};

export async function handlePreviewUpdateSet(args: { sys_id: string; instanceUrl?: string }) {
	const { sys_id, instanceUrl } = args;
	logger.info("Previewing update set", { sys_id, instanceUrl });

	try {
		return createToolResponse(await previewUpdateSet(sys_id, instanceUrl));
	} catch (error) {
		logger.error("Failed to preview update set", { sys_id, error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const previewUpdateSetEntry = defineTool({
	definition: previewUpdateSetTool,
	handle: handlePreviewUpdateSet,
	telemetry: { kind: "fixed", key: "update_set" }
});
