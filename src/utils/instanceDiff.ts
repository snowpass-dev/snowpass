/**
 * Pure set-diff logic for comparing records from two ServiceNow instances.
 *
 * This module deliberately has no I/O. The compare service fetches the rows;
 * this helper only matches records, calculates field-level changes, and applies
 * the shared list-response size guard to the combined diff rows.
 */
import { buildListResponse, type ListMeta, type NormalizedPagination } from "./pagination.js";

/** A record as returned by the ServiceNow Table API. */
export type InstanceRecord = Record<string, unknown>;

/** The before/after value of one changed field. */
export interface FieldChange {
	old: unknown;
	new: unknown;
}

/** A matched record whose non-key fields differ between the instances. */
export interface ChangedRecord {
	/** Stringified value of the configured match field. */
	key: string;
	/** Changed fields keyed by ServiceNow element name. */
	changes: Record<string, FieldChange>;
}

export interface InstanceDiff {
	onlyInA: InstanceRecord[];
	onlyInB: InstanceRecord[];
	changed: ChangedRecord[];
	/** Counts describe the complete fetched diff, before response size guarding. */
	counts: {
		onlyInA: number;
		onlyInB: number;
		changed: number;
	};
}

function isRecord(value: unknown): value is InstanceRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Convert a match-field value into a stable Map key and response key.
 * ServiceNow natural keys are normally strings, but JSON values are supported
 * as a defensive convenience for arbitrary Table API payloads.
 */
function matchKey(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
		return String(value);
	}
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

function valuesEqual(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (left === undefined || right === undefined) return false;
	try {
		return JSON.stringify(left) === JSON.stringify(right);
	} catch {
		return false;
	}
}

function fieldValue(record: InstanceRecord, field: string): unknown {
	return Object.prototype.hasOwnProperty.call(record, field) ? record[field] : null;
}

function hasEqualComparedFields(a: InstanceRecord, b: InstanceRecord, matchBy: string): boolean {
	const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const field of fields) {
		if (field === matchBy || (matchBy !== "sys_id" && field === "sys_id")) continue;
		if (!valuesEqual(fieldValue(a, field), fieldValue(b, field))) return false;
	}
	return true;
}

/**
 * Set-diff two fetched record collections using `matchBy` (normally `sys_id`,
 * or a natural key such as `name` or `number`).
 *
 * Records missing the match key are returned as only-in-A/only-in-B rather than
 * being matched accidentally. Duplicate keys are matched one-for-one and any
 * remaining records are retained as only-in rows. The match field itself is
 * excluded from the per-field changes. When a natural key is used, the
 * instance-local `sys_id` is also excluded because it is expected to differ
 * after promotion between instances.
 */
export function setDiff(
	recordsA: readonly unknown[] | unknown,
	recordsB: readonly unknown[] | unknown,
	matchBy = "sys_id"
): InstanceDiff {
	const aRecords = Array.isArray(recordsA) ? recordsA : [];
	const bRecords = Array.isArray(recordsB) ? recordsB : [];
	const aByKey = new Map<string, InstanceRecord[]>();
	const onlyInA: InstanceRecord[] = [];
	const onlyInB: InstanceRecord[] = [];
	const changed: ChangedRecord[] = [];

	for (const candidate of aRecords) {
		if (!isRecord(candidate)) continue;
		const key = matchKey(candidate[matchBy]);
		if (key === null) {
			onlyInA.push(candidate);
		} else {
			const records = aByKey.get(key);
			if (records) records.push(candidate);
			else aByKey.set(key, [candidate]);
		}
	}

	for (const candidate of bRecords) {
		if (!isRecord(candidate)) {
			continue;
		}
		const key = matchKey(candidate[matchBy]);
		if (key === null) {
			onlyInB.push(candidate);
			continue;
		}

		const matchingA = aByKey.get(key);
		if (!matchingA || matchingA.length === 0) {
			onlyInB.push(candidate);
			continue;
		}
		const exactMatchIndex = matchingA.findIndex((candidateA) =>
			hasEqualComparedFields(candidateA, candidate, matchBy)
		);
		const matchIndex = exactMatchIndex >= 0 ? exactMatchIndex : 0;
		const [a] = matchingA.splice(matchIndex, 1);
		const b = candidate;
		const changes: Record<string, FieldChange> = {};
		const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
		for (const field of fields) {
			if (field === matchBy || (matchBy !== "sys_id" && field === "sys_id")) continue;
			const oldValue = fieldValue(a, field);
			const newValue = fieldValue(b, field);
			if (!valuesEqual(oldValue, newValue)) {
				changes[field] = { old: oldValue, new: newValue };
			}
		}

		if (Object.keys(changes).length > 0) {
			changed.push({ key, changes });
		}
	}

	for (const records of aByKey.values()) {
		onlyInA.push(...records);
	}

	return {
		onlyInA,
		onlyInB,
		changed,
		counts: {
			onlyInA: onlyInA.length,
			onlyInB: onlyInB.length,
			changed: changed.length
		}
	};
}

type CompareRow =
	| { kind: "onlyInA"; value: InstanceRecord }
	| { kind: "onlyInB"; value: InstanceRecord }
	| { kind: "changed"; value: ChangedRecord };

export interface CompareSourceMetadata {
	A: ListMeta;
	B: ListMeta;
}

export interface CompareResponse extends InstanceDiff {
	/** Metadata for the combined diff rows, including the shared size guard. */
	meta: ListMeta & { sources?: CompareSourceMetadata };
}

/**
 * Shape a set diff for the MCP tool while retaining the shared ~30KB guard.
 * Rows are flattened in onlyInA → onlyInB → changed order, guarded as one
 * response, then split back into the three verdict arrays. Counts are copied
 * from the untrimmed diff so they remain complete after guarding.
 */
export function buildCompareResponse(
	diff: InstanceDiff,
	page: NormalizedPagination,
	sourceMeta?: CompareSourceMetadata
): CompareResponse {
	const rows: CompareRow[] = [
		...diff.onlyInA.map((value) => ({ kind: "onlyInA" as const, value })),
		...diff.onlyInB.map((value) => ({ kind: "onlyInB" as const, value })),
		...diff.changed.map((value) => ({ kind: "changed" as const, value }))
	];
	const guarded = buildListResponse(rows, page);
	const onlyInA: InstanceRecord[] = [];
	const onlyInB: InstanceRecord[] = [];
	const changed: ChangedRecord[] = [];

	for (const row of guarded.records as CompareRow[]) {
		if (row.kind === "onlyInA") onlyInA.push(row.value);
		else if (row.kind === "onlyInB") onlyInB.push(row.value);
		else changed.push(row.value);
	}

	return {
		onlyInA,
		onlyInB,
		changed,
		counts: diff.counts,
		meta: {
			...guarded.meta,
			...(sourceMeta ? { sources: sourceMeta } : {})
		}
	};
}
