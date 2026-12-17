/**
 * MCP Resources - Prompts
 *
 * This file provides prompt resources for MCP clients.
 * These resources allow clients that don't directly support MCP prompts
 * to still access the same prompt content through the resources interface.
 */

import { arbDocPrompt } from "../../prompts/arb/arbDocPrompt.js";

// ARB Document Generator prompt resource
export const arbDocPromptResource = {
	uri: "prompt://snowpass/arb/doc_generator",
	name: "ARB Document Generator",
	description: "Generates Architecture Review Board (ARB) documentation for table relationships",
	mimeType: "text/plain",

	// Function to dynamically retrieve the content when requested
	getContent: async () => {
		return arbDocPrompt;
	}
};
