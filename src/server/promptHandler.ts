/**
 * MCP Server prompt handlers
 *
 * Registers handlers so clients can discover and retrieve the ServiceNow
 * authoring prompts exposed by this server.
 */
import { getErrorMessage, logger } from "../utils/index.js";

// Import all MCP-compatible prompts
import { serviceNowPrompts } from "../prompts/index.js";
import { promptArgumentValidators } from "../prompts/argumentValidators.js";
import { promptRenderers } from "../prompts/promptRenderers.js";

/*
 * Set up the prompt request handlers for the MCP server
 */
export function setupPromptHandlers(server: any): void {
	// Prompt: List available prompts
	server.setRequestHandler("prompts/list", async () => {
		return {
			prompts: serviceNowPrompts
		};
	});

	// Prompt: Get specific prompt
	server.setRequestHandler("prompts/get", async (request: any) => {
		const { name, arguments: args } = request.params;
		const prompt = serviceNowPrompts.find((p) => p.name === name);

		if (!prompt) {
			logger.error("Prompt not found", { promptName: name });
			throw new Error(`Prompt "${name}" not found`);
		}

		// Refuse bad arguments before the prompt text is returned to the client.
		const validate = promptArgumentValidators.get(prompt.name);
		if (validate) {
			try {
				validate(args ?? {});
			} catch (error) {
				logger.error("Prompt arguments refused", {
					promptName: name,
					reason: getErrorMessage(error)
				});
				throw error;
			}
		}

		logger.info("Prompt requested", { promptName: name });

		// Render the arguments into the text only after validation has accepted them.
		const render = promptRenderers.get(prompt.name);
		if (render) {
			return {
				...prompt,
				messages: [{ role: "user", content: { type: "text", text: render(args ?? {}) } }]
			};
		}

		// Return the prompt directly instead of nesting it under a 'prompt' property
		return prompt;
	});
}
