/**
 * Get Current Update Set Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getCurrentUpdateSet } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getCurrentUpdateSetTool: Tool = {
	name: "get_current_update_set",
	description:
		"Read the update set currently selected for the calling user, and where that answer came from: 'preference' (the user's own selection), 'default' (the instance default, used only because the user has none) or 'none' (nothing selected, so metadata writes are not captured). " +
		"The caller's selection is a per-user preference, not the instance-wide default flag. " +
		"The read reflects the stored preference, but capture may still follow the credential session's own update set rather than this value. " +
		"Requires the admin or import_admin role. Read-only: changes nothing.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleGetCurrentUpdateSet(args: { instanceUrl?: string }) {
	const { instanceUrl } = args;
	logger.info("Reading the current update set", { instanceUrl });

	try {
		return createToolResponse(await getCurrentUpdateSet(instanceUrl));
	} catch (error) {
		logger.error("Failed to read the current update set", { error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const getCurrentUpdateSetEntry = defineTool({
	definition: getCurrentUpdateSetTool,
	handle: handleGetCurrentUpdateSet,
	telemetry: { kind: "fixed", key: "update_set" }
});
