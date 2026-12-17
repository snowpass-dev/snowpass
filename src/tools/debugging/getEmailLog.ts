/**
 * Get Email Log Tool (sys_email reader)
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
import { buildEmailLogQuery, sharedQueryParams, truncateText } from "./queryBuilder.js";
import { tableListErrorResponse } from "./tableList.js";

const TABLE = "sys_email";

/** Fixed sysparm_fields for every call; the body is opt-in. */
const BASE_FIELDS =
	"sys_id,type,state,subject,from,recipient,userid,sys_created_on,sent,error_string";

/**
 * Tool definition for reading the email log
 */
export const getEmailLogTool: Tool = {
	name: "get_email_log",
	description:
		"Read ServiceNow email log (sys_email): outbound and inbound notifications with delivery state and errors. " +
		'Use to diagnose "why didn\'t a notification get sent?" — check for state=error records or stuck send-ready items.',
	inputSchema: {
		type: "object",
		properties: {
			...sharedQueryParams,
			since_minutes: { ...sharedQueryParams.since_minutes, default: 1440 },
			order_by: { ...sharedQueryParams.order_by, default: "sys_created_on" },
			order_dir: { ...sharedQueryParams.order_dir, default: "desc" },
			state: {
				type: "string",
				description:
					"Exact delivery state to match ('error' for delivery failures, 'ready' for stuck items)",
				enum: ["ready", "sent", "error"]
			},
			type: {
				type: "string",
				description:
					"Exact email type to match (e.g. 'send-ready', 'send', 'receive'); free string"
			},
			subject_like: {
				type: "string",
				description: "Keyword the subject must contain (LIKE match)"
			},
			include_body: {
				type: "boolean",
				description: "Include the email body field (truncated at 4000 chars)",
				default: false
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

interface EmailLogRaw {
	sys_id?: unknown;
	type?: unknown;
	state?: unknown;
	subject?: unknown;
	from?: unknown;
	recipient?: unknown;
	userid?: unknown;
	sys_created_on?: unknown;
	sent?: unknown;
	error_string?: unknown;
	body?: unknown;
}

export function shapeEmailLogRecord(
	raw: EmailLogRaw,
	includeBody: boolean
): Record<string, unknown> {
	return {
		sys_id: raw.sys_id ?? null,
		type: raw.type ?? null,
		state: raw.state ?? null,
		subject: raw.subject ?? null,
		from: raw.from ?? null,
		recipient: raw.recipient ?? null,
		userid: raw.userid ?? null,
		sys_created_on: raw.sys_created_on ?? null,
		sent: raw.sent ?? null,
		error_string: raw.error_string ?? null,
		body: includeBody ? truncateText(raw.body, 4000) : null
	};
}

/**
 * Handle the get_email_log tool
 */
export async function handleGetEmailLog(args: {
	instanceUrl?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
	state?: "ready" | "sent" | "error";
	type?: string;
	subject_like?: string;
	include_body?: boolean;
}) {
	const {
		instanceUrl,
		limit,
		offset,
		order_by = "sys_created_on",
		order_dir = "desc",
		include_body = false,
		...queryArgs
	} = args;
	logger.info("Getting email log", { ...queryArgs, include_body, instanceUrl });

	let composed;
	try {
		composed = buildEmailLogQuery(queryArgs);
	} catch (error) {
		return createToolResponse(null, getErrorMessage(error));
	}

	const { params, page } = buildListParams({
		query: composed.query,
		fields: include_body ? `${BASE_FIELDS},body` : BASE_FIELDS,
		limit,
		offset,
		order_by,
		order_dir
	});

	try {
		const data = await getTableRecords(TABLE, params, false, instanceUrl);
		const shaped = (Array.isArray(data) ? data : []).map((raw) =>
			shapeEmailLogRecord(raw as EmailLogRaw, include_body)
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

export const getEmailLogEntry = defineTool({
	definition: getEmailLogTool,
	handle: handleGetEmailLog,
	telemetry: { kind: "fixed", key: "email_log" }
});
