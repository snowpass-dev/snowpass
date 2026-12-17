/**
 * App Creator Table Operations Tool
 * Unified tool for table creation, column addition, and ACL management
 */
import { Tool } from "@modelcontextprotocol/server";
import { handleAppCreatorTableOperations } from "./handler.js";
import { appCreatorTableOperationsSchema } from "./types.js";

/**
 * Tool definition for App Creator table operations
 */
export const appCreatorTableOperationsTool: Tool = {
	name: "app_creator_table_operations",
	description:
		"Scaffolds tables, columns, ACLs, and menu modules for a ServiceNow application via the App Creator Template API. " +
		"Use ONLY as part of the App Creator workflow (after create_application) when the app is in 'In Development' state. " +
		"For standalone table/field creation outside this workflow, use create_table and create_field instead.",
	inputSchema: appCreatorTableOperationsSchema as any
};

// Export handler function
export { handleAppCreatorTableOperations } from "./handler.js";

// Export types for external use
export * from "./types.js";
