/**
 * Get Transaction Logs Tool (syslog_transaction reader)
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
import { buildTransactionLogsQuery, sharedQueryParams, toFiniteNumber } from "./queryBuilder.js";
import { tableListErrorResponse } from "./tableList.js";

const TABLE = "syslog_transaction";

/** Fixed sysparm_fields for every call. */
const FIELDS =
	"sys_id,type,url,sys_created_on,sys_created_by,session,remote_ip,user_agent,cpu_time,sql_time,sql_count,business_rule_time,total_page_load_time,system_id";

/**
 * Tool definition for reading transaction performance logs
 */
export const getTransactionLogsTool: Tool = {
	name: "get_transaction_logs",
	description:
		"Read ServiceNow transaction performance logs (syslog_transaction): per-request metrics — URL, type, user, SQL time/count, CPU time, business rule time. " +
		'Find slow or CPU-heavy requests and trace a user\'s activity. Filter by type, user, or thresholds like "SQL time over 1 second".',
	inputSchema: {
		type: "object",
		properties: {
			...sharedQueryParams,
			since_minutes: { ...sharedQueryParams.since_minutes, default: 60 },
			order_by: { ...sharedQueryParams.order_by, default: "sys_created_on" },
			order_dir: { ...sharedQueryParams.order_dir, default: "desc" },
			type: {
				type: "string",
				description:
					"Exact transaction type to match (typical: 'rest', 'ui', 'soap', 'script'); values vary per instance"
			},
			created_by: {
				type: "string",
				description: "Exact creating user (sys_created_by) to match"
			},
			url_like: {
				type: "string",
				description: "Keyword the request URL must contain (LIKE match)"
			},
			min_sql_time_ms: {
				type: "number",
				description:
					"Only return transactions whose sql_time is greater than this many milliseconds (e.g. 1000 for 'over 1 second')",
				minimum: 0
			},
			min_cpu_time_ms: {
				type: "number",
				description:
					"Only return transactions whose cpu_time is greater than this many milliseconds",
				minimum: 0
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

interface TransactionLogRaw {
	sys_id?: unknown;
	type?: unknown;
	url?: unknown;
	sys_created_on?: unknown;
	sys_created_by?: unknown;
	session?: unknown;
	remote_ip?: unknown;
	user_agent?: unknown;
	cpu_time?: unknown;
	sql_time?: unknown;
	sql_count?: unknown;
	business_rule_time?: unknown;
	total_page_load_time?: unknown;
	system_id?: unknown;
}

export function shapeTransactionLogRecord(raw: TransactionLogRaw): Record<string, unknown> {
	return {
		sys_id: raw.sys_id ?? null,
		type: raw.type ?? null,
		url: raw.url ?? null,
		sys_created_on: raw.sys_created_on ?? null,
		sys_created_by: raw.sys_created_by ?? null,
		session: raw.session ?? null,
		remote_ip: raw.remote_ip ?? null,
		user_agent: raw.user_agent ?? null,
		cpu_time_ms: toFiniteNumber(raw.cpu_time),
		sql_time_ms: toFiniteNumber(raw.sql_time),
		sql_count: toFiniteNumber(raw.sql_count),
		business_rule_time_ms: toFiniteNumber(raw.business_rule_time),
		total_page_load_time_ms: toFiniteNumber(raw.total_page_load_time),
		system_id: raw.system_id ?? null
	};
}

/**
 * Handle the get_transaction_logs tool
 */
export async function handleGetTransactionLogs(args: {
	instanceUrl?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
	type?: string;
	created_by?: string;
	url_like?: string;
	min_sql_time_ms?: number;
	min_cpu_time_ms?: number;
}) {
	const {
		instanceUrl,
		limit,
		offset,
		order_by = "sys_created_on",
		order_dir = "desc",
		...queryArgs
	} = args;
	logger.info("Getting transaction logs", { ...queryArgs, instanceUrl });

	let composed;
	try {
		composed = buildTransactionLogsQuery(queryArgs);
	} catch (error) {
		return createToolResponse(null, getErrorMessage(error));
	}

	const { params, page } = buildListParams({
		query: composed.query,
		fields: FIELDS,
		limit,
		offset,
		order_by,
		order_dir
	});

	try {
		const data = await getTableRecords(TABLE, params, false, instanceUrl);
		const shaped = (Array.isArray(data) ? data : []).map(shapeTransactionLogRecord);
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

export const getTransactionLogsEntry = defineTool({
	definition: getTransactionLogsTool,
	handle: handleGetTransactionLogs,
	telemetry: { kind: "fixed", key: "transaction_log" }
});
