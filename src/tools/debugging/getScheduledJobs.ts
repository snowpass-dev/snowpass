/**
 * Get Scheduled Jobs Tool (sys_trigger reader)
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
import { buildScheduledJobsQuery, sharedQueryParams, staleTriggerNote } from "./queryBuilder.js";
import { tableListErrorResponse } from "./tableList.js";

const TABLE = "sys_trigger";

/** Fixed sysparm_fields for every call. */
const FIELDS =
	"sys_id,name,trigger_type,state,next_action,last_run,run_period,job_class,sys_created_on";

const STATE_LABELS: Record<string, string> = { "0": "ready", "1": "running", "2": "stopped" };

/**
 * Tool definition for reading scheduled jobs
 */
export const getScheduledJobsTool: Tool = {
	name: "get_scheduled_jobs",
	description:
		"Read ServiceNow scheduled jobs (sys_trigger): name, state, next run, last run, interval. " +
		"Find overdue ready jobs, currently running jobs, or when a job runs next. " +
		"Results are ordered by next_action ascending, so the most overdue or stale ready jobs appear first; narrow a large table with `name_like`.",
	inputSchema: {
		type: "object",
		properties: {
			...sharedQueryParams,
			order_by: { ...sharedQueryParams.order_by, default: "next_action" },
			order_dir: { ...sharedQueryParams.order_dir, default: "asc" },
			since_minutes: {
				...sharedQueryParams.since_minutes,
				description:
					"Optional look-back window (minutes since the job record was created, 1–43200; clamped with a note). No time filter is applied when this and `since` are omitted. Ignored when `since` is given."
			},
			state: {
				type: "string",
				description: "Exact scheduler state to match. Ignored when `overdue` is also true.",
				enum: ["ready", "running", "stopped"]
			},
			name_like: {
				type: "string",
				description: "Keyword the job name must contain (LIKE match)"
			},
			overdue: {
				type: "boolean",
				description:
					"Only ready jobs whose next_action is in the past (computed client-side). Overrides `state` when combined."
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

interface ScheduledJobRaw {
	sys_id?: unknown;
	name?: unknown;
	trigger_type?: unknown;
	state?: unknown;
	next_action?: unknown;
	last_run?: unknown;
	run_period?: unknown;
	job_class?: unknown;
	sys_created_on?: unknown;
}

export function shapeScheduledJobRecord(raw: ScheduledJobRaw): Record<string, unknown> {
	const stateCode = raw.state == null ? null : String(raw.state);
	return {
		sys_id: raw.sys_id ?? null,
		name: raw.name ?? null,
		trigger_type: raw.trigger_type ?? null,
		state: stateCode == null ? null : (STATE_LABELS[stateCode] ?? stateCode),
		state_code: stateCode,
		next_action: raw.next_action ?? null,
		last_run: raw.last_run ?? null,
		run_period: raw.run_period ?? null,
		job_class: raw.job_class ?? null,
		sys_created_on: raw.sys_created_on ?? null
	};
}

/**
 * Handle the get_scheduled_jobs tool
 */
export async function handleGetScheduledJobs(args: {
	instanceUrl?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
	state?: "ready" | "running" | "stopped";
	name_like?: string;
	overdue?: boolean;
}) {
	const {
		instanceUrl,
		limit,
		offset,
		order_by = "next_action",
		order_dir = "asc",
		...queryArgs
	} = args;
	logger.info("Getting scheduled jobs", { ...queryArgs, instanceUrl });

	let composed;
	try {
		composed = buildScheduledJobsQuery(queryArgs);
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
		const shaped = (Array.isArray(data) ? data : []).map(shapeScheduledJobRecord);
		const staleNote = staleTriggerNote(shaped);
		const pageWithNotes: NormalizedPagination = {
			...page,
			notes: [...composed.notes, ...page.notes, ...(staleNote ? [staleNote] : [])]
		};
		return {
			content: [{ type: "text", text: formatListResponse(shaped, pageWithNotes) }]
		};
	} catch (error) {
		return tableListErrorResponse(TABLE, error);
	}
}

export const getScheduledJobsEntry = defineTool({
	definition: getScheduledJobsTool,
	handle: handleGetScheduledJobs,
	telemetry: { kind: "fixed", key: "scheduled_jobs" }
});
