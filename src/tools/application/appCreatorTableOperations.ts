/**
 * App Creator Table Operations Tool
 * Unified tool for table creation, column addition, and ACL management
 *
 * This file is a wrapper around the modular implementation in the appCreator directory
 */
import { Tool } from "@modelcontextprotocol/server";
import {
	appCreatorTableOperationsTool as tool,
	handleAppCreatorTableOperations
} from "./appCreator/index.js";
import { defineTool } from "../../toolsets/types.js";

// Re-export the tool definition
export const appCreatorTableOperationsTool: Tool = tool;
// Re-export the handler function
export { handleAppCreatorTableOperations };

export const appCreatorTableOperationsEntry = defineTool({
	definition: appCreatorTableOperationsTool,
	handle: handleAppCreatorTableOperations,
	telemetry: { kind: "fixed", key: "app" },
	mutates: true,
	writeGuard: "none"
});
