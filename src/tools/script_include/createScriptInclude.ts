/**
 * Create Script Include Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord, createTableRecords } from "../../services/index.js";
import { getCurrentUpdateSet } from "../../services/updateset/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScopeToSysId } from "@utils/scopeResolver.js";
import { resolveScriptIncludeTemplate } from "./templateResolver.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool, type ToolContext } from "../../toolsets/types.js";

/**
 * Tool definition for creating a script include
 */
export const createScriptIncludeTool: Tool = {
	name: "create_script_include",
	description: "Create a new script include in ServiceNow",
	inputSchema: {
		type: "object",
		properties: {
			name: {
				type: "string",
				description: "Name of the script include (required)"
			},
			script: {
				type: "string",
				description: "JavaScript code for the script include (required)"
			},
			description: {
				type: "string",
				description: "Description of the script include (optional)"
			},
			client_callable: {
				type: "boolean",
				description: "Whether the script include can be called from client scripts",
				default: false
			},
			active: {
				type: "boolean",
				description: "Whether the script include is active",
				default: true
			},
			application_scope: {
				type: "string",
				description: "The application scope to create the script include in (optional)"
			},
			dry_run: {
				type: "boolean",
				description: "Preview the record that would be created without writing anything."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["name"]
	}
};

/**
 * Handle the create_script_include tool
 */
export async function handleCreateScriptInclude(
	args: {
		name: string;
		script?: string;
		description?: string;
		client_callable?: boolean;
		active?: boolean;
		application_scope?: string;
		dry_run?: boolean;
		instanceUrl?: string;
	},
	ctx: ToolContext
) {
	const {
		name,
		script = "",
		description = "",
		client_callable = false,
		active = true,
		application_scope,
		dry_run,
		instanceUrl
	} = args;

	let app_scope: string | undefined = application_scope;

	logger.info("Creating script include", { name });

	try {
		const { server, clientCapabilities } = ctx;
		const supportsFormElicitation = clientCapabilities?.elicitation?.form !== undefined;

		// Prepare the data for the script include record
		const data: Record<string, any> = {
			name,
			script,
			description,
			client_callable: client_callable,
			active: active
		};

		if (app_scope === undefined || app_scope === null || app_scope === "") {
			if (supportsFormElicitation) {
				const result_elicited_scope_name = await server.elicitInput(
					{
						message: "[Optional] Enter the scope name, id or sys_id",
						requestedSchema: {
							type: "object",
							properties: {
								scope: {
									type: "string",
									description: "Scope name, id or sys_id"
								}
							}
						}
					},
					{
						timeout: 120000
					}
				);

				switch (result_elicited_scope_name.action) {
					case "accept":
						if (result_elicited_scope_name.content?.scope) {
							app_scope = String(result_elicited_scope_name.content.scope);
						} else {
							app_scope = "global";
						}
						break;
					case "decline":
					case "cancel":
						app_scope = "global";
						break;
					default:
						app_scope = "global";
						break;
				}
			} else {
				// Elicitation not supported, default to global scope
				logger.info("Elicitation not supported by client, defaulting to global scope");
				app_scope = "global";
			}
		}

		let resolvedScope: string | undefined = undefined;
		// Resolve scope if provided and pass as params to createTableRecord

		resolvedScope = await resolveScopeToSysId(app_scope, instanceUrl);

		const url_params: Record<string, string> = {};

		if (resolvedScope) {
			url_params.sysparm_transaction_scope = resolvedScope;
		} else {
			logger.warn("Could not resolve scope, will proceed without scope", {
				providedScope: app_scope
			});
		}

		if (dry_run) {
			// A preview must never fail because the update-set lookup failed: an
			// unreadable selection only changes what the note says.
			let updateSet = "unknown";
			let note =
				"No record was created. Re-run without dry_run to apply. The active update set could not be resolved.";
			try {
				const { current } = await getCurrentUpdateSet(instanceUrl);
				updateSet = current?.name ?? "unknown";
				note = current
					? `No record was created. Re-run without dry_run to apply. The script would land in update set "${current.name}".`
					: "No record was created. Re-run without dry_run to apply. No update set is selected, so the script would not be captured.";
			} catch (error) {
				logger.warn("Could not resolve the active update set for the preview", { error });
			}

			return createToolResponse({
				action: "dry_run",
				would: "create",
				table: "sys_script_include",
				payload: {
					name,
					sys_scope: resolvedScope,
					script_length: script.length,
					client_callable,
					active
				},
				update_set: updateSet,
				note
			});
		}

		let result: any = null;

		if (script == "" || script == undefined || script == null) {
			if (!supportsFormElicitation) {
				// Elicitation not supported, use basic_class template
				logger.info("Elicitation not supported by client, using basic_class template");
				data.script = resolveScriptIncludeTemplate("basic_class", name);
				result = await createTableRecord(
					"sys_script_include",
					data,
					url_params,
					false,
					instanceUrl
				);
			} else {
				const result_elicited_script = await server.elicitInput({
					message: "Select the template for the script include",
					requestedSchema: {
						type: "object",
						properties: {
							template: {
								type: "string",
								title: "Script Include Template",
								description: "Template for the script include",
								enum: [
									"basic_script",
									"constants",
									"snc_override",
									"ajax_processor",
									"api_wrapper"
								],
								enumNames: [
									"Basic Script",
									"Constants",
									"SNC Override",
									"Ajax Processor",
									"API Wrapper"
								]
							}
						},
						required: ["template"]
					}
				});

				const selectedScriptTemplate = {
					multipleScripts: false,
					scripts: [] as string[],
					description: [] as string[]
				};

				switch (result_elicited_script.action) {
					case "accept":
						if (result_elicited_script.content?.template) {
							if (result_elicited_script.content.template === "snc_override") {
								selectedScriptTemplate.multipleScripts = true;
								selectedScriptTemplate.scripts = [
									resolveScriptIncludeTemplate("override_util", name),
									resolveScriptIncludeTemplate("override_util_snc", name)
								];

								let description = {
									util: `Exposed script include ${name}. This script include is used to override the ${name}SNC script include.`,
									util_snc: `[WARNING: Customers should NOT modify this script]

The purpose of this script include is to provide default behaviours for the ${name} script include.
To change the behaviour of these methods (or add new methods), Customers should override/add new methods to the ${name} script include.`
								};
								selectedScriptTemplate.description = [
									description.util,
									description.util_snc
								];
							} else {
								selectedScriptTemplate.multipleScripts = false;
								selectedScriptTemplate.scripts = [
									resolveScriptIncludeTemplate(
										String(result_elicited_script.content.template),
										name
									)
								];
							}
						} else {
							throw new Error("No template selected");
						}
						break;
					case "decline":
					case "cancel":
						selectedScriptTemplate.multipleScripts = false;
						selectedScriptTemplate.scripts = [
							resolveScriptIncludeTemplate("basic_class", name)
						];
						break;
					default:
						selectedScriptTemplate.multipleScripts = false;
						selectedScriptTemplate.scripts = [
							resolveScriptIncludeTemplate("basic_class", name)
						];
						break;
				}

				if (selectedScriptTemplate.multipleScripts) {
					let script_util = {
						...data,
						script: selectedScriptTemplate.scripts[0],
						description: selectedScriptTemplate.description[0],
						name: name
					};
					let script_util_snc = {
						...data,
						script: selectedScriptTemplate.scripts[1],
						description: selectedScriptTemplate.description[1],
						name: `${name}SNC`,
						sys_policy: "read"
					};
					let records = [script_util, script_util_snc];
					logger.info("Creating override script includes for", { name });
					result = await createTableRecords(
						"sys_script_include",
						records,
						url_params,
						false,
						instanceUrl
					);
				} else {
					data.script = selectedScriptTemplate.scripts[0];
					logger.info("Creating script include", { name });
					result = await createTableRecord(
						"sys_script_include",
						data,
						url_params,
						false,
						instanceUrl
					);
				}
			}
		} else {
			logger.info("Creating script include", { name });
			result = await createTableRecord(
				"sys_script_include",
				data,
				url_params,
				false,
				instanceUrl
			);
		}

		return createToolResponse({
			success: true,
			script_include: result
		});
	} catch (error) {
		logger.error("Failed to create script include", { name, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createScriptIncludeEntry = defineTool({
	definition: createScriptIncludeTool,
	handle: handleCreateScriptInclude,
	telemetry: { kind: "fixed", key: "script_include" },
	mutates: true,
	writeGuard: "metadata",
	writeTable: "sys_script_include",
	requiresScripting: true
});
