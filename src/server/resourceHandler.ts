/**
 * MCP Server resource handlers
 *
 * Implements resource handling for the MCP server, allowing clients to
 * discover and retrieve resources such as prompts.
 */
import { logger, getErrorMessage } from "../utils/index.js";
// The module will be available at runtime after compilation
import { serviceNowResources } from "../resources/index.js";

// Type definition for MCP resource objects
interface McpResource {
	uri: string;
	name: string;
	description?: string;
	mimeType?: string;
	getContent?: () => Promise<string>;
}

/**
 * Set up the resource request handlers for the MCP server
 * @param server - The MCP server instance
 */
export function setupResourceHandlers(server: any): void {
	// Resource: List available resources
	server.setRequestHandler("resources/list", async () => {
		return {
			resources: serviceNowResources
		};
	});

	// Resource: Get specific resource
	server.setRequestHandler("resources/read", async (request: any) => {
		const { uri } = request.params;

		// Find the matching resource based on URI
		const resource = serviceNowResources.find((r: McpResource) => r.uri === uri);

		if (!resource) {
			logger.error("Resource not found", { resourceUri: uri });
			throw new Error(`Resource "${uri}" not found`);
		}

		try {
			// Get the resource content
			const content = resource.getContent ? await resource.getContent() : null;

			if (!content) {
				throw new Error(`Failed to get content for resource "${uri}"`);
			}

			logger.info("Resource requested", { resourceUri: uri });
			return {
				contents: [
					{
						uri,
						mimeType: resource.mimeType || "text/plain",
						text: content
					}
				]
			};
		} catch (error) {
			logger.error("Failed to get resource content", {
				resourceUri: uri,
				error: getErrorMessage(error)
			});
			throw new Error(`Failed to get resource content: ${getErrorMessage(error)}`);
		}
	});
}
