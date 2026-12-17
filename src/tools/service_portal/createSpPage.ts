/**
 * Create SP Page Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const createSpPageTool: Tool = {
	name: "create_sp_page",
	description: "Create a new Service Portal page.",
	inputSchema: {
		type: "object",
		properties: {
			id: { type: "string", description: "Page ID (URL-friendly identifier, required)" },
			title: { type: "string", description: "Page title (required)" },
			short_description: { type: "string", description: "Short description of the page" },
			css: { type: "string", description: "Page-level CSS" },
			category: { type: "string", description: "Page category" },
			public: { type: "boolean", description: "Whether the page is publicly accessible" },
			draft: { type: "boolean", description: "Whether the page is a draft" },
			roles: {
				type: "string",
				description: "Comma-separated roles required to view the page"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["id", "title"]
	}
};

export async function handleCreateSpPage(args: {
	id: string;
	title: string;
	short_description?: string;
	css?: string;
	category?: string;
	public?: boolean;
	draft?: boolean;
	roles?: string;
	instanceUrl?: string;
}) {
	const { id, title, instanceUrl, ...rest } = args;
	logger.info("Creating SP page", { id, title });

	try {
		const recordData: Record<string, any> = { id, title, ...rest };

		if (recordData.public !== undefined) {
			recordData.public = String(recordData.public);
		}
		if (recordData.draft !== undefined) {
			recordData.draft = String(recordData.draft);
		}

		for (const key of Object.keys(recordData)) {
			if (recordData[key] === undefined) {
				delete recordData[key];
			}
		}

		const result = await createTableRecord(
			"sp_page",
			recordData,
			undefined,
			false,
			instanceUrl
		);
		return createToolResponse({ success: true, record: result });
	} catch (error) {
		logger.error("Failed to create SP page", { error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createSpPageEntry = defineTool({
	definition: createSpPageTool,
	handle: handleCreateSpPage,
	telemetry: { kind: "fixed", key: "page" },
	mutates: true
});
