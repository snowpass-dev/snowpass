/**
 * Create Update Set Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createUpdateSet } from "../../services/updateset/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScopeToSysId } from "@utils/scopeResolver.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const createUpdateSetTool: Tool = {
	name: "create_update_set",
	description:
		"Create an update set in the 'in progress' state, optionally scoped to an application. " +
		"`application_scope` takes the application name (or its technical scope, or its sys_id); when a name does not resolve, pass the scope's sys_id instead. " +
		"The new set is not selected — call switch_update_set afterwards to capture changes in it. " +
		"Requires the admin or import_admin role.",
	inputSchema: {
		type: "object",
		properties: {
			name: {
				type: "string",
				description: "Name of the update set (required)"
			},
			description: {
				type: "string",
				description: "Description of the update set (optional)"
			},
			application_scope: {
				type: "string",
				description:
					"Application scope for the set: application name, technical scope (e.g. 'sn_ex_sp') or scope sys_id (optional)"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["name"]
	}
};

export async function handleCreateUpdateSet(args: {
	name: string;
	description?: string;
	application_scope?: string;
	instanceUrl?: string;
}) {
	const { name, description, application_scope, instanceUrl } = args;
	logger.info("Creating update set", { name, application_scope, instanceUrl });

	let applicationSysId: string | undefined;
	if (application_scope) {
		try {
			applicationSysId = await resolveScopeToSysId(application_scope, instanceUrl);
		} catch (error) {
			logger.warn("Application scope resolution failed", {
				application_scope,
				error: getErrorMessage(error)
			});
			applicationSysId = undefined;
		}

		if (!applicationSysId) {
			return createToolResponse(
				null,
				`Could not resolve application scope "${application_scope}". Pass the application scope's sys_id instead of its name.`
			);
		}
	}

	try {
		const updateSet = await createUpdateSet(
			{ name, description, applicationSysId },
			instanceUrl
		);
		return createToolResponse({ success: true, update_set: updateSet });
	} catch (error) {
		logger.error("Failed to create update set", { name, error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const createUpdateSetEntry = defineTool({
	definition: createUpdateSetTool,
	handle: handleCreateUpdateSet,
	telemetry: { kind: "fixed", key: "update_set" },
	mutates: true,
	writeGuard: "none"
});
