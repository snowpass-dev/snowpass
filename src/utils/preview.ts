/**
 * Helpers for `dry_run` previews: describe what a write would change without
 * performing it.
 */

export interface FieldChange {
	before: unknown;
	after: unknown;
}

/** Characters a preview record may occupy once serialized. */
const PREVIEW_RECORD_LIMIT = 500;
/** Longest a single string field stays before it is truncated. */
const PREVIEW_FIELD_LIMIT = 80;

function capStrings(record: Record<string, unknown>, limit: number): Record<string, unknown> {
	const capped: Record<string, unknown> = {};
	for (const [field, value] of Object.entries(record)) {
		capped[field] =
			typeof value === "string" && value.length > limit
				? `${value.slice(0, limit - 1)}…`
				: value;
	}
	return capped;
}

/**
 * Shrink a record so its JSON stays small enough to read in a preview: long
 * strings are truncated and trailing fields are dropped once the budget is hit.
 */
export function capPreviewRecord(
	record: Record<string, unknown>,
	limit = PREVIEW_RECORD_LIMIT
): Record<string, unknown> {
	let fieldLimit = PREVIEW_FIELD_LIMIT;
	let capped = capStrings(record, fieldLimit);
	while (JSON.stringify(capped).length > limit && fieldLimit > 8) {
		fieldLimit = Math.floor(fieldLimit / 2);
		capped = capStrings(record, fieldLimit);
	}

	const entries = Object.entries(capped);
	while (entries.length > 1 && JSON.stringify(Object.fromEntries(entries)).length > limit) {
		entries.pop();
	}
	return Object.fromEntries(entries);
}

/** Only fields the caller is changing, so a preview reads as a diff, not a dump. */
export function diffFields(
	before: Record<string, unknown>,
	after: Record<string, unknown>
): Record<string, FieldChange> {
	const changes: Record<string, FieldChange> = {};
	for (const [field, next] of Object.entries(after)) {
		const prev = before[field] ?? null;
		if (JSON.stringify(prev) !== JSON.stringify(next))
			changes[field] = { before: prev, after: next };
	}
	return changes;
}
