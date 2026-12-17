/**
 * Table Relationship Diagram prompt (architecture review document) - MCP Format
 *
 * This file defines the table relationship diagram prompt in the Model Context Protocol format.
 */

import { arbDocPrompt } from "./arbDocPrompt.js";

export const arbDocPromptMcp = {
	name: "arb_doc_generator",
	description:
		"Generates a table relationship diagram (mermaid ER diagram plus relationship table) for a set of ServiceNow tables, e.g. for an architecture review document",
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
				description: "Generate a relationship diagram for incident, user and CI tables"
			}
		]
	}
};
