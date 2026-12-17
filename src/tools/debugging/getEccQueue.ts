/**
 * Get ECC Queue Tool (ecc_queue reader)
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import {
	buildListParams,
	formatListResponse,
	type NormalizedPagination
} from "@utils/pagination.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";
import { buildEccQueueQuery, sharedQueryParams, truncateText } from "./queryBuilder.js";
import { tableListErrorResponse } from "./tableList.js";

const TABLE = "ecc_queue";

/** Fixed sysparm_fields for every call; payloads are opt-in. */
const BASE_FIELDS =
	"sys_id,name,queue,agent,topic,state,sys_created_on,sys_created_by,error_string,ecc_count";

/**
 * Tool definition for reading the ECC queue
 */
export const getEccQueueTool: Tool = {
	name: "get_ecc_queue",
	description:
		"Read the ServiceNow ECC queue (ecc_queue): messages between the instance and MID Servers / integrations, with direction, topic, agent, state and errors. " +
		'Use for integration troubleshooting — "why is the MID Server not responding?", "which integrations failed?".',
	inputSchema: {
		type: "object",
		properties: {
			...sharedQueryParams,
			since_minutes: { ...sharedQueryParams.since_minutes, default: 240 },
			order_by: { ...sharedQueryParams.order_by, default: "sys_created_on" },
			order_dir: { ...sharedQueryParams.order_dir, default: "desc" },
			queue: {
				type: "string",
				description: "Exact queue direction to match",
				enum: ["input", "output"]
			},
			state: {
				type: "string",
				description: "Exact state to match (e.g. 'error' for failed messages)",
				enum: ["ready", "processing", "processed", "error"]
			},
			agent: {
				type: "string",
				description: "Exact agent to match, e.g. 'mid.server.*'"
			},
			topic: {
				type: "string",
				description: "Exact topic to match, e.g. 'HeartbeatProbe'"
			},
			include_payload: {
				type: "boolean",
				description:
					"Include the raw payload and response_payload fields (truncated at 4000 chars)",
				default: false
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

interface EccQueueRaw {
	sys_id?: unknown;
	name?: unknown;
	queue?: unknown;
	agent?: unknown;
	topic?: unknown;
	state?: unknown;
	sys_created_on?: unknown;
	sys_created_by?: unknown;
	error_string?: unknown;
	ecc_count?: unknown;
	payload?: unknown;
	response_payload?: unknown;
}

export function shapeEccQueueRecord(
	raw: EccQueueRaw,
	includePayload: boolean
): Record<string, unknown> {
	return {
		sys_id: raw.sys_id ?? null,
		name: raw.name ?? null,
		queue: raw.queue ?? null,
		agent: raw.agent ?? null,
		topic: raw.topic ?? null,
		state: raw.state ?? null,
		sys_created_on: raw.sys_created_on ?? null,
		sys_created_by: raw.sys_created_by ?? null,
		error_string: raw.error_string ?? null,
		ecc_count: raw.ecc_count ?? null,
		payload: includePayload ? truncateText(raw.payload, 4000) : null,
		response_payload: includePayload ? truncateText(raw.response_payload, 4000) : null
	};
}

/**
 * Handle the get_ecc_queue tool
 */
export async function handleGetEccQueue(args: {
	instanceUrl?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
	queue?: "input" | "output";
	state?: "ready" | "processing" | "processed" | "error";
	agent?: string;
	topic?: string;
	include_payload?: boolean;
}) {
	const {
		instanceUrl,
		limit,
		offset,
		order_by = "sys_created_on",
		order_dir = "desc",
		include_payload = false,
		...queryArgs
	} = args;
	logger.info("Getting ECC queue", { ...queryArgs, include_payload, instanceUrl });

	let composed;
	try {
		composed = buildEccQueueQuery(queryArgs);
	} catch (error) {
		return createToolResponse(null, getErrorMessage(error));
	}

	const { params, page } = buildListParams({
		query: composed.query,
		fields: include_payload ? `${BASE_FIELDS},payload,response_payload` : BASE_FIELDS,
		limit,
		offset,
		order_by,
		order_dir
	});

	try {
		const data = await getTableRecords(TABLE, params, false, instanceUrl);
		const shaped = (Array.isArray(data) ? data : []).map((raw) =>
			shapeEccQueueRecord(raw as EccQueueRaw, include_payload)
		);
		const pageWithNotes: NormalizedPagination = {
			...page,
			notes: [...composed.notes, ...page.notes]
		};
		return {
			content: [{ type: "text", text: formatListResponse(shaped, pageWithNotes) }]
		};
	} catch (error) {
		return tableListErrorResponse(TABLE, error);
	}
}

export const getEccQueueEntry = defineTool({
	definition: getEccQueueTool,
	handle: handleGetEccQueue,
	telemetry: { kind: "fixed", key: "ecc_queue" }
});
