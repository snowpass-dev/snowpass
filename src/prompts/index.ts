/**
 * MCP Prompts Index
 *
 * This file collects and exports all MCP-compatible prompts for use with the Model Context Protocol.
 */

import { arbDocPromptMcp } from "./arb/index.js";
import { storyGenPrompt } from "./story/index.js";
import { sessionTimeoutPromptMcp } from "./session_timeout/index.js";

// Export the array of all available MCP-compatible prompts
export const serviceNowPrompts = [
	arbDocPromptMcp,
	storyGenPrompt,
	sessionTimeoutPromptMcp
	// Add additional MCP prompts here as they are created
];

/**
 * Get all available MCP prompts
 * @returns An array of all MCP-compatible prompts
 */
export function getAllMcpPrompts() {
	return serviceNowPrompts;
}

/**
 * Get a specific MCP prompt by name
 * @param name The name of the prompt (e.g., 'arb_doc_generator')
 * @returns The requested MCP prompt or undefined if not found
 */
export function getMcpPrompt(name: string) {
	return serviceNowPrompts.find((prompt) => prompt.name === name);
}
