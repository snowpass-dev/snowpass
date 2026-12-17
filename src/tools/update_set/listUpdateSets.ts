/**
 * List Update Sets Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { listUpdateSets } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const listUpdateSetsTool: Tool = {
	name: "list_update_sets",
	description:
		"List update sets on the instance, ordered by name. Filter by state (e.g. 'in progress', 'complete') and/or a raw encoded query such as 'nameLIKEDeploy'. " +
		"This lists every set on the instance, not just the caller's selection — use get_current_update_set for that. " +
		"Requires the admin or import_admin role. Read-only: changes nothing.",
	inputSchema: {
		type: "object",
		properties: {
			state: {
				type: "string",
				description: "Exact state to match, e.g. 'in progress' or 'complete'"
			},
			query: {
				type: "string",
				description:
					"Raw encoded query, ANDed with the other filters, e.g. 'nameLIKEDeploy^sys_created_by=admin'"
			},
			limit: {
				type: "number",
				description: "Maximum number of sets to return (default 50, capped at 200)"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleListUpdateSets(args: {
	state?: string;
	query?: string;
	limit?: number;
	instanceUrl?: string;
}) {
	const { instanceUrl, ...filters } = args;
	logger.info("Listing update sets", { ...filters, instanceUrl });

	try {
		const updateSets = await listUpdateSets(filters, instanceUrl);
		return createToolResponse({ count: updateSets.length, update_sets: updateSets });
	} catch (error) {
		logger.error("Failed to list update sets", { error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const listUpdateSetsEntry = defineTool({
	definition: listUpdateSetsTool,
	handle: handleListUpdateSets,
	telemetry: { kind: "fixed", key: "update_set" }
});
