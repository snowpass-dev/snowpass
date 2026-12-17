/**
 * MCP Resources Index
 *
 * This file collects and exports all MCP-compatible resources for use with the Model Context Protocol.
 */

import { arbDocPromptResource } from "./arb/prompts.js"; // Will be compiled to .js at runtime
import { storyGenPromptResource } from "./story/prompts.js"; // Will be compiled to .js at runtime
import { guideResources } from "./guides/index.js";

// Export the array of all available MCP-compatible resources
export const serviceNowResources = [
	arbDocPromptResource,
	storyGenPromptResource,
	...guideResources
	// Add additional MCP resources here as they are created
];

/**
 * Get all available MCP resources
 * @returns An array of all MCP-compatible resources
 */
export function getAllMcpResources() {
	return serviceNowResources;
}

/**
 * Get a specific MCP resource by URI
 * @param uri The URI of the resource
 * @returns The requested MCP resource or undefined if not found
 */
export function getMcpResource(uri: string) {
	return serviceNowResources.find((resource) => resource.uri === uri);
}
