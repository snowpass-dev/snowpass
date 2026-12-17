/**
 * The caller's current update set.
 *
 * ServiceNow stores a user's selection in `sys_user_preference`
 * (`name=sys_update_set^user=<sys_id>`). `sys_update_set.is_default` is the
 * instance-wide default and switching it does not move the calling user, so it
 * is only a fallback when the user has no preference of their own.
 */
import { getTableRecord, getTableRecords } from "../table/index.js";
import { getCurrentUser } from "../user/index.js";
import { logger, getErrorMessage } from "../../utils/index.js";

/** The endpoint `get_me` uses to learn who is calling. */
export const CURRENT_USER_ENDPOINT = "/api/now/ui/user/current_user";

/** The fields every update-set read asks for. */
export const UPDATE_SET_FIELDS = "sys_id,name,state,description,application,is_default";

/** Preference name ServiceNow uses for the caller's selected update set. */
export const UPDATE_SET_PREFERENCE = "sys_update_set";

export interface UpdateSetSummary {
	sys_id: string;
	name: string;
	state?: string;
	description?: string;
	application?: string;
	is_default?: boolean;
}

export interface CurrentUpdateSet {
	current: UpdateSetSummary | null;
	source: "preference" | "default" | "none";
	note?: string;
}

/** A stored preference row: its own sys_id and the update set it points at. */
export interface UpdateSetPreference {
	sys_id: string;
	value: string | null;
}

function nonEmptyString(raw: unknown): string | undefined {
	return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/**
 * Read a field as a plain string, unwrapping `sysparm_display_value=all`
 * pairs to the stored value.
 */
export function fieldValue(raw: unknown): string | undefined {
	const direct = nonEmptyString(raw);
	if (direct) return direct;
	if (raw == null || typeof raw !== "object") return undefined;
	return nonEmptyString((raw as { value?: unknown }).value);
}

/** The display value of a `{ value, display_value }` pair, when there is none. */
export function fieldDisplay(raw: unknown): string | undefined {
	if (raw == null || typeof raw !== "object") return undefined;
	return nonEmptyString((raw as { display_value?: unknown }).display_value);
}

/** Shape one `sys_update_set` record, tolerating display-value objects. */
export function normalizeUpdateSetRecord(
	raw: Record<string, unknown> | null | undefined
): UpdateSetSummary {
	const record = raw ?? {};
	const summary: UpdateSetSummary = {
		sys_id: fieldValue(record.sys_id) ?? "",
		// A set whose stored name is empty still needs a label: fall back to the
		// display value rather than returning "".
		name: fieldValue(record.name) ?? fieldDisplay(record.name) ?? ""
	};

	const state = fieldValue(record.state);
	if (state) summary.state = state;
	const description = fieldValue(record.description);
	if (description) summary.description = description;
	const application = fieldValue(record.application);
	if (application) summary.application = application;

	const isDefault = fieldValue(record.is_default);
	if (isDefault !== undefined) summary.is_default = isDefault === "true";

	return summary;
}

/**
 * Fallback identity path: a `javascript:` value in an encoded query, evaluated
 * server-side.
 *
 * Trustworthy only when it returns exactly one row. An instance that does not
 * evaluate `javascript:` there ignores the filter and returns the whole table,
 * so a multi-row answer means the query proved nothing and must not be read as
 * "the first row is the caller".
 */
async function findCallerFromSysUserQuery(instanceUrl?: string): Promise<string | undefined> {
	const records = await getTableRecords(
		"sys_user",
		{
			sysparm_query: "sys_id=javascript:gs.getUserID()",
			sysparm_fields: "sys_id",
			// Two rows are enough to tell "one match" from "filter ignored".
			sysparm_limit: "2"
		},
		false,
		instanceUrl
	);

	if (!Array.isArray(records) || records.length !== 1) return undefined;
	return fieldValue(records[0]?.sys_id);
}

/**
 * Ask the platform to filter a table by `javascript:gs.getUserID()` and read the
 * caller's own id back out of the matching rows.
 *
 * Needed for federated identities that have no readable `sys_user` row: the
 * filter is still evaluated server-side against the reference column, and every
 * returned row names the caller. Accepted only when every row names the same
 * id, so a filter the instance ignored (many unrelated users) never passes.
 */
async function findCallerFromPlatformEcho(instanceUrl?: string): Promise<string | undefined> {
	const records = await getTableRecords(
		"sys_user_preference",
		{
			sysparm_query: "user=javascript:gs.getUserID()",
			sysparm_fields: "user",
			sysparm_limit: "5"
		},
		false,
		instanceUrl
	);

	if (!Array.isArray(records) || records.length === 0) return undefined;
	const ids = new Set(
		records.map((record) => fieldValue(record.user)).filter((id): id is string => Boolean(id))
	);
	return ids.size === 1 ? [...ids][0] : undefined;
}

/**
 * Resolve the calling user's sys_id.
 *
 * Primary path: the same identity endpoint `get_me` uses, which works for
 * federated callers whose `sys_user` row the caller cannot read. The enriched
 * `sys_id` is preferred, then `user_sys_id` from the endpoint itself.
 *
 * Fallbacks, used only when that endpoint yields no id: a single-row `sys_user`
 * lookup, then the id the platform itself echoes back for
 * `javascript:gs.getUserID()`. Both refuse ambiguous answers rather than
 * picking a row.
 */
export async function getCurrentUserSysId(instanceUrl?: string): Promise<string> {
	let identityFailure: unknown;
	try {
		const identity = await getCurrentUser(false, instanceUrl);
		const resolved = fieldValue(identity?.sys_id) ?? fieldValue(identity?.user_sys_id);
		if (resolved) return resolved;
		identityFailure = new Error("the endpoint returned no user id");
	} catch (error) {
		identityFailure = error;
	}

	const fallback = await findCallerFromSysUserQuery(instanceUrl);
	if (fallback) return fallback;

	const echoed = await findCallerFromPlatformEcho(instanceUrl);
	if (echoed) return echoed;

	throw new Error(
		`Could not resolve the current user: the identity endpoint (${CURRENT_USER_ENDPOINT}) ` +
			`did not return a user id (${getErrorMessage(identityFailure)}), and neither fallback ` +
			`(a single-row sys_user lookup, the platform echo of gs.getUserID()) resolved one.`
	);
}

/**
 * Read the update-set preference of one user. Returns `null` when the user has
 * never selected a set.
 */
export async function readUpdateSetPreference(
	userId: string,
	instanceUrl?: string
): Promise<UpdateSetPreference | null> {
	const records = await getTableRecords(
		"sys_user_preference",
		{
			sysparm_query: `name=${UPDATE_SET_PREFERENCE}^user=${userId}`,
			sysparm_fields: "sys_id,value",
			sysparm_limit: "1"
		},
		false,
		instanceUrl
	);

	if (!Array.isArray(records) || records.length === 0) return null;
	const record = records[0] ?? {};
	return {
		sys_id: fieldValue(record.sys_id) ?? "",
		value: fieldValue(record.value) ?? null
	};
}

/**
 * The update set currently selected for the caller, and where that answer
 * came from. Never throws for "nothing selected": that is `source: "none"`.
 */
export async function getCurrentUpdateSet(instanceUrl?: string): Promise<CurrentUpdateSet> {
	const userId = await getCurrentUserSysId(instanceUrl);
	const preference = await readUpdateSetPreference(userId, instanceUrl);

	if (preference?.value) {
		try {
			const record = await getTableRecord(
				"sys_update_set",
				preference.value,
				{ sysparm_display_value: "all" },
				undefined,
				instanceUrl
			);
			if (record) {
				return { current: normalizeUpdateSetRecord(record), source: "preference" };
			}
		} catch (error) {
			// A stale preference (deleted set, lost access) must not hide the
			// fallback path.
			logger.warn("The update set preference could not be read", {
				sysId: preference.value,
				error: getErrorMessage(error)
			});
		}
	}

	const defaults = await getTableRecords(
		"sys_update_set",
		{
			sysparm_query: "is_default=true^state=in progress",
			sysparm_fields: UPDATE_SET_FIELDS,
			sysparm_limit: "1"
		},
		false,
		instanceUrl
	);

	if (Array.isArray(defaults) && defaults.length > 0) {
		return {
			current: normalizeUpdateSetRecord(defaults[0]),
			source: "default",
			note: "No per-user selection; this is the instance default update set. Switching to a set pins a preference for the calling user only."
		};
	}

	return {
		current: null,
		source: "none",
		note: "No update set selected; metadata writes will not be captured."
	};
}
