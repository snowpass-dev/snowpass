/**
 * MCP Resources - Prompts
 *
 * This file provides prompt resources for MCP clients.
 * These resources allow clients that don't directly support MCP prompts
 * to still access the same prompt content through the resources interface.
 */

import { storyGenerationPrompt } from "../../prompts/story/storyGenPrompt.js";

// Story Generator prompt resource
export const storyGenPromptResource = {
	uri: "prompt://servicenow-mcp/story/story_generator",
	name: "Story Generator",
	description: "Generates story details for rm_story table in ServiceNow",
	mimeType: "text/plain",

	// Function to dynamically retrieve the content when requested
	getContent: async () => {
		return storyGenerationPrompt;
	}
};
