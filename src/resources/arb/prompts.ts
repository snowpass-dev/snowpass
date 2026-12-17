/**
 * MCP Resources - Prompts
 *
 * This file provides prompt resources for MCP clients.
 * These resources allow clients that don't directly support MCP prompts
 * to still access the same prompt content through the resources interface.
 */

import { arbDocPrompt } from "../../prompts/arb/arbDocPrompt.js";

// Table relationship diagram prompt resource
export const arbDocPromptResource = {
	uri: "prompt://servicenow-mcp/arb/doc_generator",
	name: "Table Relationship Diagram Generator",
	description:
		"Generates a table relationship diagram (mermaid ER diagram plus relationship table) for a set of ServiceNow tables, e.g. for an architecture review document",
	mimeType: "text/plain",

	// Function to dynamically retrieve the content when requested
	getContent: async () => {
		return arbDocPrompt;
	}
};
