import { Tool } from "@modelcontextprotocol/server";
import { logger } from "../../utils/index.js";
import { getUsers } from "../../services/user/index.js";
import { handleServiceNowError } from "@utils/toolHelpers.js";
import { formatListResponse } from "@utils/pagination.js";
import { searchUsers, userSearchProperties, type IUserSearchArgs } from "@utils/userSearch.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for searching users on any authenticated ServiceNow instance.
 */
export const getUserTool: Tool = {
	name: "get_user",
	title: "Get User",
	description:
		"Search for users by name on ANY authenticated ServiceNow instance. " +
		"Returns matching users with their email to differentiate between users with similar names. " +
		"Pass `instanceUrl` to target a specific instance; if omitted, falls back to the instance configured at startup.",
	inputSchema: {
		type: "object",
		properties: {
			...userSearchProperties,
			instanceUrl: instanceUrlProperty
		},
		required: ["name"]
	}
};

export interface IGetUserArgs extends IUserSearchArgs {
	instanceUrl?: string;
}

/**
 * Handle the get_user tool
 * @param args - Tool arguments
 * @returns Tool response with user records
 */
export async function handleGetUser(args: IGetUserArgs) {
	const { name, email, instanceUrl } = args;
	logger.info("Searching for users", args);

	try {
		const { data, page } = await searchUsers(args, (params) => getUsers(params, instanceUrl));
		logger.info("Successfully retrieved users", {
			count: Array.isArray(data) ? data.length : 0
		});
		return { content: [{ type: "text", text: formatListResponse(data, page) }] };
	} catch (error) {
		return handleServiceNowError(error, "user", instanceUrl ?? "default", {
			name,
			email
		});
	}
}

export const getUserEntry = defineTool({
	definition: getUserTool,
	handle: handleGetUser,
	telemetry: { kind: "fixed", key: "user" }
});
