/**
 * ARB (Architecture Review Board) Document Prompt for Table Relationship Diagrams - MCP Format
 *
 * This file defines the ARB document prompt in the Model Context Protocol format.
 */

import { arbDocPrompt } from "./arbDocPrompt.js";

export const arbDocPromptMcp = {
	name: "arb_doc_generator",
	description: "Generates Architecture Review Board (ARB) documentation for table relationships",
	arguments: [
		{
			name: "table_names",
			description: "List of ServiceNow table names to analyze. Type: array of strings.",
			required: false
		}
	],
	messages: [
		{
			role: "user",
			content: {
				type: "text",
				text: arbDocPrompt
			}
		}
	],
	_meta: {
		model: "default",
		examples: [
			{
				arguments: {
					table_names: ["incident", "sys_user", "cmdb_ci"]
				},
				description: "Generate an ARB document for incident, user and CI relationships"
			}
		]
	}
};
