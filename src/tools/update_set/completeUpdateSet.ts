/**
 * Complete Update Set Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { completeUpdateSet } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const completeUpdateSetTool: Tool = {
	name: "complete_update_set",
	description:
		"Mark an update set complete. An already-complete set is returned unchanged and nothing is written. " +
		"Completing the calling user's current set leaves their preference pointing at a completed set, so the next metadata write is not captured until they switch to another in-progress set. " +
		"Requires the admin or import_admin role.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: {
				type: "string",
				description: "sys_id of the update set to complete (required)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["sys_id"]
	}
};

export async function handleCompleteUpdateSet(args: { sys_id: string; instanceUrl?: string }) {
	const { sys_id, instanceUrl } = args;
	logger.info("Completing update set", { sys_id, instanceUrl });

	try {
		const updateSet = await completeUpdateSet(sys_id, instanceUrl);
		return createToolResponse({
			success: true,
			update_set: updateSet,
			note: "The calling user's preference can still point at this completed set, so the next metadata write is not captured until they switch to another in-progress set."
		});
	} catch (error) {
		logger.error("Failed to complete update set", { sys_id, error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const completeUpdateSetEntry = defineTool({
	definition: completeUpdateSetTool,
	handle: handleCompleteUpdateSet,
	telemetry: { kind: "fixed", key: "update_set" },
	mutates: true,
	writeGuard: "none"
});
