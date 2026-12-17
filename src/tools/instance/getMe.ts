import { Tool } from "@modelcontextprotocol/server";
import { logger } from "../../utils/index.js";
import { getCurrentUser } from "../../services/user/index.js";
import { createToolResponse, handleServiceNowError } from "@utils/toolHelpers.js";
import { includeManagementChainProperty } from "@utils/userSearch.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting the currently logged-in user from any
 * authenticated ServiceNow instance.
 */
export const getMeTool: Tool = {
	name: "get_me",
	title: "Get Current User",
	description:
		"Get the currently logged-in user's name, sys_id, and profile from ANY authenticated ServiceNow instance. " +
		"Useful for identifying who the AI assistant is working with. " +
		"Pass `instanceUrl` to target a specific instance; if omitted, falls back to the instance configured at startup.",
	inputSchema: {
		type: "object",
		properties: {
			include_management_chain: includeManagementChainProperty,
			instanceUrl: instanceUrlProperty
		},
		required: []
	}
};

/**
 * Handle the get_me tool
 * @returns Tool response with current user info
 */
export async function handleGetMe(args?: {
	include_management_chain?: boolean;
	instanceUrl?: string;
}) {
	const includeManagementChain = args?.include_management_chain ?? true;
	const instanceUrl = args?.instanceUrl;
	logger.info("Getting current user", { includeManagementChain, instanceUrl });

	try {
		const data = await getCurrentUser(includeManagementChain, instanceUrl);
		logger.info("Successfully retrieved current user");
		return createToolResponse(data);
	} catch (error) {
		return handleServiceNowError(error, "current user", instanceUrl ?? "default");
	}
}

export const getMeEntry = defineTool({
	definition: getMeTool,
	handle: handleGetMe,
	telemetry: { kind: "fixed", key: "user" }
});
