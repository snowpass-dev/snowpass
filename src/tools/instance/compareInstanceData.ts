import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { createToolResponse, handleServiceNowError } from "@utils/toolHelpers.js";
import { originOf } from "@auth/instanceCredentials.js";
import { compareInstanceData } from "@services/instance/index.js";
import { buildCompareResponse } from "@utils/instanceDiff.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for comparing the same table/query across two instances.
 */
export const compareInstanceDataTool: Tool = {
	name: "compare_instance_data",
	title: "Compare Instance Data",
	description:
		"Compare the same ServiceNow table query across two instances. Fetches both sides through the " +
		"unified instance-credentials path and returns onlyInA, onlyInB, and changed records; changed " +
		"records include per-field old/new values. Match records by sys_id by default, or set match_by " +
		"to a stable natural key when records have different sys_ids. Use fields to keep the response " +
		"small; the response includes counts for the complete fetched diff even when rows are size-guarded.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrlA: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description: "Origin URL of the first ServiceNow instance (the A side)."
			},
			instanceUrlB: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description: "Origin URL of the second ServiceNow instance (the B side)."
			},
			table: {
				type: "string",
				description: "The name of the ServiceNow table to compare."
			},
			query: {
				type: "string",
				description:
					"Optional ServiceNow encoded query applied identically to both instances."
			},
			fields: {
				type: "string",
				description:
					"Optional comma-separated field selection. The match_by field is always included in the fetch."
			},
			match_by: {
				type: "string",
				default: "sys_id",
				description:
					"Field used to match records across instances. Defaults to sys_id; use a natural key such as name or number when promoted records receive fresh sys_ids."
			},
			limit: {
				type: "number",
				default: 20,
				description:
					"Maximum rows fetched from each instance (default: 20; values above 100 are clamped to 100 and reported in meta.notes)."
			},
			offset: {
				type: "number",
				default: 0,
				description: "Number of records to skip on each instance (default: 0)."
			}
		},
		required: ["instanceUrlA", "instanceUrlB", "table"]
	}
};

export interface CompareInstanceDataArgs {
	instanceUrlA?: string;
	instanceUrlB?: string;
	table?: string;
	query?: string;
	fields?: string;
	match_by?: string;
	limit?: number;
	offset?: number;
}

/**
 * Handle compare_instance_data: validate the two named instances, fetch both
 * sides, and shape the pure diff into the canonical guarded response envelope.
 */
export async function handleCompareInstanceData(args: CompareInstanceDataArgs = {}) {
	const instanceUrlA = originOf(args.instanceUrlA);
	const instanceUrlB = originOf(args.instanceUrlB);
	const table = typeof args.table === "string" ? args.table.trim() : "";
	const matchBy = typeof args.match_by === "string" ? args.match_by.trim() : "sys_id";

	if (instanceUrlA === null) {
		return createToolResponse(null, `Invalid instanceUrlA: "${args.instanceUrlA ?? ""}"`);
	}
	if (instanceUrlB === null) {
		return createToolResponse(null, `Invalid instanceUrlB: "${args.instanceUrlB ?? ""}"`);
	}
	if (!table) {
		return createToolResponse(null, "table must be a non-empty table name");
	}
	if (!matchBy) {
		return createToolResponse(null, "match_by must be a non-empty field name");
	}

	try {
		logger.info("Comparing instance data", {
			instanceUrlA,
			instanceUrlB,
			table,
			query: args.query,
			fields: args.fields,
			matchBy,
			limit: args.limit,
			offset: args.offset
		});

		const result = await compareInstanceData({
			instanceUrlA,
			instanceUrlB,
			table,
			query: args.query,
			fields: args.fields,
			match_by: matchBy,
			limit: args.limit,
			offset: args.offset
		});
		const response = buildCompareResponse(result.diff, result.page, result.sourceMeta);
		return createToolResponse(response);
	} catch (error) {
		logger.error("Failed to compare instance data", {
			instanceUrlA,
			instanceUrlB,
			table,
			error
		});
		return handleServiceNowError(
			error,
			"instance data comparison",
			`${instanceUrlA} and ${instanceUrlB}`
		);
	}
}

export const compareInstanceDataEntry = defineTool({
	definition: compareInstanceDataTool,
	handle: handleCompareInstanceData,
	telemetry: { kind: "fixed", key: "instance" }
});
