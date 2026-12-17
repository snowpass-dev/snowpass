import type { Toolset } from "../../toolsets/types.js";
import { createScriptIncludeEntry } from "./createScriptInclude.js";

export const scriptIncludeToolset: Toolset = {
	id: "script_include",
	description: "Script include creation with templates",
	defaultEnabled: true,
	tools: [createScriptIncludeEntry]
};
