/**
 * Validate Encoded Query Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { logger } from "../../utils/index.js";
import { validateQuery } from "../../utils/queryLint.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for linting an encoded query before it is sent
 */
export const validateQueryTool: Tool = {
	name: "validate_query",
	description:
		'Check an encoded query for the mistakes that silently return nothing or the wrong rows: SQL-style " AND "/" OR " instead of "^"/"^OR", SQL "ORDER BY" instead of "ORDERBY"/"ORDERBYDESC", a leading or trailing "^", unbalanced parentheses inside a javascript: clause, and whitespace around "^" separators. Returns valid, a list of issues, and concrete corrected queries where they can be computed. It never contacts the instance, so it works even when credentials have been rejected.',
	inputSchema: {
		type: "object",
		properties: {
			query: {
				type: "string",
				description:
					'The encoded query to check, e.g. "active=true^priority=1^ORDERBYDESCsys_created_on".'
			}
		},
		required: ["query"]
	}
};

/**
 * Handle the validate_query tool
 */
export async function handleValidateQuery(args: { query: string }) {
	logger.info("Validating encoded query");

	const result = validateQuery(args.query);

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(result, null, 2)
			}
		]
	};
}

export const validateQueryEntry = defineTool({
	definition: validateQueryTool,
	handle: handleValidateQuery,
	telemetry: { kind: "none" }
});
