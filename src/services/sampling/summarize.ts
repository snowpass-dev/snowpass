/**
 * MCP Sampling service for generating AI summaries
 * Uses the connected client's LLM to generate summaries via MCP sampling
 */
import type { Server } from "@modelcontextprotocol/server";
import { logger } from "../../utils/index.js";

export interface SummarizeOptions {
	maxTokens?: number;
	systemPrompt?: string;
}

/**
 * Default prompt for summarizing ServiceNow work notes
 */
const DEFAULT_WORK_NOTES_PROMPT = `You are analyzing work notes from a ServiceNow support case/task. 
Provide a concise summary that includes:

1. **Key Issue**: What is the main problem or request?
2. **Timeline**: Key events in chronological order
3. **Current Status**: Where things stand now
4. **Action Items**: Any pending tasks or next steps

Keep the summary brief but comprehensive. Focus on actionable information.`;

/**
 * Use MCP sampling to generate a summary of text
 *
 * @param server - The calling session's server; the request goes to that session's client
 * @param text - The text content to summarize
 * @param options - Configuration options for the summary
 * @returns Promise<string> - The generated summary
 */
export async function generateSummary(
	server: Server,
	text: string,
	options: SummarizeOptions = {}
): Promise<string> {
	const { maxTokens = 1000, systemPrompt = DEFAULT_WORK_NOTES_PROMPT } = options;

	logger.info({ textLength: text.length, maxTokens }, "Requesting summary via MCP sampling");

	const messages: Array<{
		role: "user" | "assistant";
		content: { type: "text"; text: string };
	}> = [];

	// Add system prompt as user message (MCP sampling uses user/assistant roles)
	if (systemPrompt) {
		messages.push({
			role: "user" as const,
			content: { type: "text" as const, text: systemPrompt }
		});
		// Add assistant acknowledgment to set up the context
		messages.push({
			role: "assistant" as const,
			content: {
				type: "text" as const,
				text: "I understand. I will analyze the work notes and provide a concise summary with the key issue, timeline, current status, and action items."
			}
		});
	}

	// Add the actual work notes to summarize
	messages.push({
		role: "user" as const,
		content: {
			type: "text" as const,
			text: `Please summarize the following work notes:\n\n${text}`
		}
	});

	try {
		const response = await server.createMessage({
			messages,
			maxTokens
		});

		if (response.content.type !== "text") {
			throw new Error(`Unexpected response type from sampling: ${response.content.type}`);
		}

		logger.info(
			{ responseLength: response.content.text.length },
			"Successfully generated summary via MCP sampling"
		);

		return response.content.text;
	} catch (error) {
		logger.error({ error }, "Failed to generate summary via MCP sampling");
		throw error;
	}
}

/**
 * Format journal entries into a text block for summarization
 *
 * @param entries - Array of journal entries with value, sys_created_on, and sys_created_by
 * @returns Formatted text block
 */
export function formatEntriesForSummary(
	entries: Array<{
		value: string;
		sys_created_on: string;
		sys_created_by: string;
	}>
): string {
	if (!entries || entries.length === 0) {
		return "";
	}

	return entries
		.map((entry) => {
			const date = entry.sys_created_on || "Unknown date";
			const author = entry.sys_created_by || "Unknown";
			const value = entry.value || "";

			return `[${date}] ${author}:\n${value}`;
		})
		.join("\n\n---\n\n");
}
