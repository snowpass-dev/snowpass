import { basicScript } from "./templates/basic_script.js";
import { constantsScript } from "./templates/constants_script.js";
import { ajaxProcessorScript } from "./templates/ajax_processor_script.js";
import { apiWrapperScript } from "./templates/api_wrapper_script.js";
import { overrideUtilScript } from "./templates/override_util_script.js";
import { overrideUtilSncScript } from "./templates/override_util_snc_script.js";

// Resolve a script include template by name and render it with the provided script name
export function resolveScriptIncludeTemplate(templateName: string, scriptName: string): string {
	switch (templateName) {
		case "basic_script":
			return basicScript(scriptName);
		case "constants":
			return constantsScript(scriptName);
		case "ajax_processor":
			return ajaxProcessorScript(scriptName);
		case "api_wrapper":
			return apiWrapperScript(scriptName);
		case "override_util":
			return overrideUtilScript(scriptName);
		case "override_util_snc":
			return overrideUtilSncScript(scriptName);
		default:
			return basicScript(scriptName);
	}
}
