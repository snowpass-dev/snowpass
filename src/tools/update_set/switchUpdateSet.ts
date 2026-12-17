/**
 * Switch Update Set Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { findUpdateSetsByName, switchUpdateSet } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const switchUpdateSetTool: Tool = {
	name: "switch_update_set",
	description:
		"Select an update set for the calling user, by sys_id or by exact name: the switch writes the caller's sys_update_set preference. " +
		"That preference is per-user: it affects only the calling user and never changes the instance-wide default set or anyone else's selection. " +
		"Metadata capture is not read from that preference: ServiceNow captures a write into the update set of the credential session the request runs in (with browser-captured credentials, the session your browser extension stored), so a write can land in a different set than the one selected here, even from a brand-new server process. " +
		"Confirm where a change landed with preview_update_set instead of assuming. " +
		"Pass sys_id when the name is ambiguous. Requires the admin or import_admin role.",
	inputSchema: {
		type: "object",
		properties: {
			sys_id: {
				type: "string",
				description: "sys_id of the update set to select (takes precedence over name)"
			},
			name: {
				type: "string",
				description: "Exact name of the update set to select, used when sys_id is not given"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

export async function handleSwitchUpdateSet(args: {
	sys_id?: string;
	name?: string;
	instanceUrl?: string;
}) {
	const { sys_id, name, instanceUrl } = args;
	logger.info("Switching update set", { sys_id, name, instanceUrl });

	let targetSysId = sys_id;

	if (!targetSysId) {
		if (!name) {
			return createToolResponse(null, "Pass either sys_id or name to switch update sets.");
		}

		try {
			const matches = await findUpdateSetsByName(name, instanceUrl);
			if (matches.length === 0) {
				return createToolResponse(null, `No update set named "${name}".`);
			}
			if (matches.length > 1) {
				return createToolResponse(
					null,
					`More than one update set is named "${name}" (${matches.length} matches). Pass sys_id instead.`
				);
			}
			targetSysId = matches[0].sys_id;
		} catch (error) {
			logger.error("Failed to look up the update set by name", {
				name,
				error: getErrorMessage(error)
			});
			return createToolResponse(null, getErrorMessage(error));
		}
	}

	try {
		const result = await switchUpdateSet(targetSysId, instanceUrl);
		return createToolResponse({
			success: true,
			previous: result.previous,
			current: result.current,
			note: "The switch affects only the calling user; other users keep their own selection."
		});
	} catch (error) {
		logger.error("Failed to switch update set", {
			sys_id: targetSysId,
			error: getErrorMessage(error)
		});
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const switchUpdateSetEntry = defineTool({
	definition: switchUpdateSetTool,
	handle: handleSwitchUpdateSet,
	telemetry: { kind: "fixed", key: "update_set" },
	mutates: true,
	writeGuard: "none"
});
