/**
 * Get System Logs Tool (syslog reader)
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
import { buildSystemLogsQuery, sharedQueryParams, truncateText } from "./queryBuilder.js";
import { tableListErrorResponse } from "./tableList.js";

const TABLE = "syslog";

/** Fixed sysparm_fields for every call. */
const FIELDS =
	"sys_id,level,source,message,sys_created_on,sys_created_by,sys_class_name,context_map";

const LEVEL_LABELS: Record<string, string> = {
	"0": "info",
	"1": "warn",
	"2": "error",
	"3": "fatal"
};

/**
 * Tool definition for reading system logs
 */
export const getSystemLogsTool: Tool = {
	name: "get_system_logs",
	description:
		"Read ServiceNow system logs (syslog table): errors, warnings and info messages from all applications and custom code, newest first. " +
		"Filter by severity level, time window, source (app scope), or message keyword. Each record includes parsed logging context (scope, thread, transaction id, caller, job name). " +
		'Use this to answer "what errors happened recently?", "what failed in app X?". For raw flexibility the table is also reachable via get_table_data.',
	inputSchema: {
		type: "object",
		properties: {
			...sharedQueryParams,
			since_minutes: { ...sharedQueryParams.since_minutes, default: 60 },
			order_by: { ...sharedQueryParams.order_by, default: "sys_created_on" },
			order_dir: { ...sharedQueryParams.order_dir, default: "desc" },
			level: {
				type: "string",
				description: "Exact severity level to match",
				enum: ["info", "warn", "error", "fatal"]
			},
			min_level: {
				type: "string",
				description:
					"Severity threshold (warn and above, etc.). Ignored when `level` is also given.",
				enum: ["info", "warn", "error", "fatal"]
			},
			source: {
				type: "string",
				description: "Exact source (application scope) to match, e.g. 'sn_aci'"
			},
			message_like: {
				type: "string",
				description: "Keyword the message must contain (LIKE match)"
			},
			created_by: {
				type: "string",
				description: "Exact creating user (sys_created_by) to match"
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

interface SystemLogRaw {
	sys_id?: unknown;
	level?: unknown;
	source?: unknown;
	message?: unknown;
	sys_created_on?: unknown;
	sys_created_by?: unknown;
	sys_class_name?: unknown;
	context_map?: unknown;
}

/** Rename a context_map key into the shaped record's key. */
const CONTEXT_KEYS: Array<[string, string]> = [
	["_scope", "scope"],
	["_thread_name", "thread"],
	["_logged_in_user", "logged_in_user"],
	["_txid", "txid"],
	["caller", "caller"],
	["job_name", "job_name"],
	["_system_id", "system_id"]
];

/** Parse context_map defensively; a parse failure yields `null`, never a throw. */
function parseContext(raw: unknown): Record<string, unknown> | null {
	if (typeof raw !== "string" || raw === "") return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const source = parsed as Record<string, unknown>;
		const context: Record<string, unknown> = {};
		for (const [from, to] of CONTEXT_KEYS) {
			if (source[from] != null) context[to] = source[from];
		}
		return context;
	} catch {
		return null;
	}
}

export function shapeSystemLogRecord(raw: SystemLogRaw): Record<string, unknown> {
	const levelCode = raw.level == null ? null : String(raw.level);
	return {
		sys_id: raw.sys_id ?? null,
		level: levelCode == null ? null : (LEVEL_LABELS[levelCode] ?? levelCode),
		level_code: levelCode,
		source: raw.source ?? null,
		message: truncateText(raw.message, 2000),
		sys_created_on: raw.sys_created_on ?? null,
		sys_created_by: raw.sys_created_by ?? null,
		sys_class_name: raw.sys_class_name ?? null,
		context: parseContext(raw.context_map)
	};
}

/**
 * Handle the get_system_logs tool
 */
export async function handleGetSystemLogs(args: {
	instanceUrl?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
	level?: "info" | "warn" | "error" | "fatal";
	min_level?: "info" | "warn" | "error" | "fatal";
	source?: string;
	message_like?: string;
	created_by?: string;
}) {
	const {
		instanceUrl,
		limit,
		offset,
		order_by = "sys_created_on",
		order_dir = "desc",
		...queryArgs
	} = args;
	logger.info("Getting system logs", { ...queryArgs, instanceUrl });

	let composed;
	try {
		composed = buildSystemLogsQuery(queryArgs);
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
		const shaped = (Array.isArray(data) ? data : []).map(shapeSystemLogRecord);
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

export const getSystemLogsEntry = defineTool({
	definition: getSystemLogsTool,
	handle: handleGetSystemLogs,
	telemetry: { kind: "fixed", key: "syslog" }
});
