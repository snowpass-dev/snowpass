/**
 * Execute Background Script Tool
 *
 * Runs server-side JavaScript on a ServiceNow instance via sys.scripts.do.
 * This is the programmatic equivalent of navigating to System Definition > Scripts - Background.
 */
import { Tool } from "@modelcontextprotocol/server";
import { executeBackgroundScript } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for executing a background script
 */
export const executeBackgroundScriptTool: Tool = {
	name: "execute_background_script",
	description:
		"Execute a server-side JavaScript script on the ServiceNow instance via the Background Scripts module (sys.scripts.do). " +
		"Use gs.print() to produce output. Supports GlideRecord queries, GlideSystem calls, and any server-side API. " +
		"The script runs with the permissions of the authenticated user, or as another user when asUser is provided. " +
		"GlideRecord fails silently: insert()/update()/deleteRecord() return null/false instead of throwing when a write is refused, and a misspelled field in addQuery() makes the query return every row. " +
		"So gs.print() the return value of every write, confirm through a fresh GlideRecord, check field names with gr.isValidField(), and end with a printed summary (e.g. updated=3 refused=0). " +
		"Read the resource guide://snowpass/server-scripts before writing anything non-trivial.",
	inputSchema: {
		type: "object",
		properties: {
			script: {
				type: "string",
				description:
					"The server-side JavaScript to execute. Use gs.print() to output results. " +
					'Example: gs.print("Hello from " + gs.getUserName());'
			},
			scope: {
				type: "string",
				description:
					'Application scope to run the script in (default: "global"). ' +
					"Use a scope sys_id or scope name to run in a scoped context.",
				default: "global"
			},
			asUser: {
				type: "string",
				description:
					"Optional username (user_name) or sys_id of a user to impersonate while running the script: " +
					"it executes with that user's identity/roles and resulting changes are audited as theirs. " +
					"Requires admin credentials (or the 'impersonator' role for non-admin targets) and scope=global; " +
					"impersonation is reverted automatically when the script ends. " +
					"NOTE: plain GlideRecord bypasses ACLs even when impersonating — use GlideRecordSecure or " +
					"gr.canRead()/canWrite()/canCreate() for permission-realistic behavior."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["script"]
	}
};

/**
 * Handle the execute_background_script tool
 */
export async function handleExecuteBackgroundScript(args: {
	script: string;
	scope?: string;
	asUser?: string;
	instanceUrl?: string;
}) {
	const { script, scope = "global", asUser, instanceUrl } = args;
	logger.info("Handling execute_background_script", {
		scriptLength: script.length,
		scope,
		asUser: asUser || undefined
	});

	const result = await executeBackgroundScript(script, scope, instanceUrl, asUser);

	if (!result.success) {
		return createToolResponse(null, result.output);
	}

	return createToolResponse({
		success: true,
		output: result.output,
		durationMs: result.durationMs
	});
}

export const executeBackgroundScriptEntry = defineTool({
	definition: executeBackgroundScriptTool,
	handle: handleExecuteBackgroundScript,
	telemetry: { kind: "fixed", key: "background_script" },
	mutates: true,
	writeGuard: "none",
	requiresScripting: true
});
