/**
 * What an update set captured, not what deploying it would do.
 *
 * Reads `sys_update_xml`, the records ServiceNow stores for every change made
 * inside a set, and aggregates them by action and target table. Ordering,
 * dependencies and collisions are deployment concerns and deliberately absent.
 */
import { getTableRecords } from "../table/index.js";
import { fieldValue } from "./currentUpdateSet.js";

/** A single captured update. */
export interface UpdateSetPreviewEntry {
	sys_id: string;
	name?: string;
	type?: string;
	target_table?: string;
	action?: string;
	sys_updated_on?: string;
}

export interface UpdateSetPreview {
	sys_id: string;
	counts: {
		total: number;
		by_action: Record<string, number>;
		by_target_table: Record<string, number>;
		by_type: Record<string, number>;
	};
	entries: UpdateSetPreviewEntry[];
	truncated: boolean;
	note: string;
}

/** Rows requested per preview; hitting it means the count is a floor. */
export const PREVIEW_LIMIT = 200;

const FIELDS = "sys_id,name,type,target_table,action,sys_updated_on";

/** Label used for entries that carry no action or target table. */
const UNKNOWN = "unknown";

/**
 * Captured records are named `<table>_<32 hex>`; the platform may leave
 * `target_table` blank even though the name still carries the table.
 */
const NAME_TABLE = /^(.*)_[0-9a-f]{32}$/;

export const PREVIEW_NOTE =
	"Lists the updates captured in this set, not a deployment plan: they are not ordered, batched or checked for dependencies or collisions. The platform may leave the target table blank on a captured record; the tool then derives it from the record name and records the type it does report. Preview only — nothing is changed.";

/** The captured table: the field when present, else the name's prefix. */
function resolveTargetTable(record: Record<string, unknown>): string | undefined {
	const explicit = fieldValue(record.target_table);
	if (explicit) return explicit;
	const name = fieldValue(record.name);
	const match = name ? NAME_TABLE.exec(name) : null;
	const derived = match?.[1];
	return derived ? derived : undefined;
}

function shapeEntry(raw: Record<string, unknown>): UpdateSetPreviewEntry {
	const entry: UpdateSetPreviewEntry = { sys_id: fieldValue(raw.sys_id) ?? "" };
	const name = fieldValue(raw.name);
	if (name) entry.name = name;
	const type = fieldValue(raw.type);
	if (type) entry.type = type;
	const targetTable = resolveTargetTable(raw);
	if (targetTable) entry.target_table = targetTable;
	const action = fieldValue(raw.action);
	if (action) entry.action = action;
	const updatedOn = fieldValue(raw.sys_updated_on);
	if (updatedOn) entry.sys_updated_on = updatedOn;
	return entry;
}

/** Preview the updates captured in one update set. */
export async function previewUpdateSet(
	sysId: string,
	instanceUrl?: string
): Promise<UpdateSetPreview> {
	const records = await getTableRecords(
		"sys_update_xml",
		{
			sysparm_query: `update_set=${sysId}`,
			sysparm_fields: FIELDS,
			sysparm_limit: String(PREVIEW_LIMIT)
		},
		false,
		instanceUrl
	);

	const rows = Array.isArray(records) ? records : [];
	const entries = rows.map(shapeEntry);

	const by_action: Record<string, number> = {};
	const by_target_table: Record<string, number> = {};
	const by_type: Record<string, number> = {};
	for (const entry of entries) {
		const action = entry.action ?? UNKNOWN;
		by_action[action] = (by_action[action] ?? 0) + 1;
		const table = entry.target_table ?? UNKNOWN;
		by_target_table[table] = (by_target_table[table] ?? 0) + 1;
		const type = entry.type ?? UNKNOWN;
		by_type[type] = (by_type[type] ?? 0) + 1;
	}

	return {
		sys_id: sysId,
		counts: { total: entries.length, by_action, by_target_table, by_type },
		entries,
		truncated: rows.length >= PREVIEW_LIMIT,
		note: PREVIEW_NOTE
	};
}
