/**
 * Scripting Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { executeBackgroundScriptEntry } from "./executeBackgroundScript.js";

export const scriptingToolset: Toolset = {
	id: "scripting",
	description: "Execute background scripts via sys.scripts.do",
	defaultEnabled: true,
	tools: [executeBackgroundScriptEntry]
};
