/**
 * Update set CRUD: list, create, switch and complete.
 *
 * Switching is a per-user preference write, never a change to the
 * instance-wide `is_default` flag, so one caller's switch cannot move anyone
 * else.
 */
import {
	createTableRecord,
	getTableRecord,
	getTableRecords,
	updateTableRecord
} from "../table/index.js";
import {
	UPDATE_SET_FIELDS,
	UPDATE_SET_PREFERENCE,
	getCurrentUserSysId,
	normalizeUpdateSetRecord,
	readUpdateSetPreference,
	type UpdateSetSummary
} from "./currentUpdateSet.js";

const TABLE = "sys_update_set";

/** Default page size for listUpdateSets. */
export const DEFAULT_LIST_LIMIT = 50;

/** Hard cap for listUpdateSets; larger values are clamped. */
export const MAX_LIST_LIMIT = 200;

export interface ListUpdateSetsArgs {
	state?: string;
	query?: string;
	limit?: number;
}

export interface CreateUpdateSetArgs {
	name: string;
	description?: string;
	applicationSysId?: string;
}

export interface SwitchUpdateSetResult {
	previous: string | null;
	current: string;
}

/** Clamp a requested limit into [1, MAX_LIST_LIMIT]. */
export function clampListLimit(limit?: number): number {
	const requested = limit == null ? DEFAULT_LIST_LIMIT : Number(limit);
	if (!Number.isFinite(requested)) return DEFAULT_LIST_LIMIT;
	return Math.min(Math.max(Math.floor(requested), 1), MAX_LIST_LIMIT);
}

/** Build the encoded query for a list call: filters first, then the order. */
export function buildListQuery(args: { state?: string; query?: string }): string {
	const clauses: string[] = [];
	if (args.state) clauses.push(`state=${args.state}`);
	if (args.query) clauses.push(args.query);
	clauses.push("ORDERBYname");
	return clauses.join("^");
}

export async function listUpdateSets(
	args: ListUpdateSetsArgs,
	instanceUrl?: string
): Promise<UpdateSetSummary[]> {
	const records = await getTableRecords(
		TABLE,
		{
			sysparm_query: buildListQuery(args),
			sysparm_fields: UPDATE_SET_FIELDS,
			sysparm_limit: String(clampListLimit(args.limit))
		},
		false,
		instanceUrl
	);

	return (Array.isArray(records) ? records : []).map((record) =>
		normalizeUpdateSetRecord(record)
	);
}

export async function createUpdateSet(
	args: CreateUpdateSetArgs,
	instanceUrl?: string
): Promise<UpdateSetSummary> {
	const record: Record<string, string> = { name: args.name, state: "in progress" };
	if (args.description) record.description = args.description;
	if (args.applicationSysId) record.application = args.applicationSysId;

	const created = await createTableRecord(TABLE, record, undefined, false, instanceUrl);
	return normalizeUpdateSetRecord(created);
}

/**
 * Point the calling user's update-set preference at `sysId`.
 * Updates the existing preference row when there is one, otherwise creates it.
 */
export async function switchUpdateSet(
	sysId: string,
	instanceUrl?: string
): Promise<SwitchUpdateSetResult> {
	const userId = await getCurrentUserSysId(instanceUrl);
	const preference = await readUpdateSetPreference(userId, instanceUrl);
	const previous = preference?.value ?? null;

	if (preference) {
		await updateTableRecord(
			"sys_user_preference",
			preference.sys_id,
			{ value: sysId },
			false,
			instanceUrl
		);
	} else {
		await createTableRecord(
			"sys_user_preference",
			{ name: UPDATE_SET_PREFERENCE, value: sysId, user: userId, type: "string" },
			undefined,
			false,
			instanceUrl
		);
	}

	// Read back rather than trusting the write: a preference the caller cannot
	// see would otherwise look like a successful switch.
	const confirmed = await readUpdateSetPreference(userId, instanceUrl);
	if (confirmed?.value !== sysId) {
		throw new Error(
			`Failed to switch the update set: the stored preference is "${confirmed?.value ?? "unset"}" instead of "${sysId}".`
		);
	}

	return { previous, current: sysId };
}

/**
 * Mark a set complete. An already-complete set is returned unchanged and
 * nothing is written.
 */
export async function completeUpdateSet(
	sysId: string,
	instanceUrl?: string
): Promise<UpdateSetSummary> {
	const record = await getTableRecord(TABLE, sysId, undefined, undefined, instanceUrl);
	const current = normalizeUpdateSetRecord(record);
	if (current.state === "complete") return current;

	const updated = await updateTableRecord(
		TABLE,
		sysId,
		{ state: "complete" },
		false,
		instanceUrl
	);
	return normalizeUpdateSetRecord(updated);
}

/** Read one set, for tools that need it before acting. */
export async function getUpdateSet(sysId: string, instanceUrl?: string): Promise<UpdateSetSummary> {
	const record = await getTableRecord(TABLE, sysId, undefined, undefined, instanceUrl);
	return normalizeUpdateSetRecord(record);
}

/** Find a set by exact name; returns every match so the caller can refuse ties. */
export async function findUpdateSetsByName(
	name: string,
	instanceUrl?: string
): Promise<UpdateSetSummary[]> {
	const records = await getTableRecords(
		TABLE,
		{
			sysparm_query: `name=${name}`,
			sysparm_fields: UPDATE_SET_FIELDS,
			sysparm_limit: "2"
		},
		false,
		instanceUrl
	);

	return (Array.isArray(records) ? records : []).map((record) =>
		normalizeUpdateSetRecord(record)
	);
}
