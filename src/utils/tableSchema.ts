/**
 * Table column lookup with a short per-process cache.
 *
 * ServiceNow silently ignores what it does not recognise: a query condition
 * on a misspelled field is dropped (the query returns every row), and a
 * write to a misspelled field is discarded. Both look like success. The
 * column list from /api/now/ui/meta includes inherited columns (incident
 * gets task's fields), so it is the right source for catching both.
 */
import { getTableMetadata } from "../services/table/tableMetadata.js";
import { parseConditions } from "./queryLint.js";
import { logger, getErrorMessage } from "./index.js";

export interface ColumnInfo {
	name: string;
	internalType: string;
	/** Target table when the column is a reference. */
	reference?: string;
	/** Display field of the reference target (e.g. sys_user.name). */
	referenceDisplayField?: string;
	/** UI choice type: 1/3 are fixed dropdowns, 2 accepts free text. */
	choiceType?: number;
	/** Valid choices, when the column has a choice list. */
	choices?: { value: string; label: string }[];
}

export type ColumnMap = Map<string, ColumnInfo>;

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; columns: ColumnMap | null }>();

/** Test hook. */
export function clearColumnCache(): void {
	cache.clear();
}

/**
 * Columns of `table`, or null when they cannot be determined (unknown table,
 * metadata API refused, network error). Callers must treat null as "skip the
 * check", never as "no columns".
 */
export async function getTableColumns(
	table: string,
	instanceUrl?: string
): Promise<ColumnMap | null> {
	const key = `${instanceUrl ?? ""}|${table}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.columns;

	let columns: ColumnMap | null = null;
	try {
		const meta = await getTableMetadata(table, instanceUrl);
		const raw = meta?.result?.columns;
		if (raw && typeof raw === "object" && Object.keys(raw).length > 0) {
			columns = new Map();
			for (const [name, info] of Object.entries(raw as Record<string, any>)) {
				const choices = Array.isArray(info?.choices)
					? (info.choices as any[])
							.filter((c) => c && typeof c.value === "string" && c.value !== "")
							.map((c) => ({
								value: String(c.value),
								label: String(c.label ?? c.value)
							}))
					: undefined;
				columns.set(name, {
					name,
					internalType: String(info?.internal_type ?? info?.type ?? ""),
					reference: info?.reference ? String(info.reference) : undefined,
					referenceDisplayField: info?.reference_display_field
						? String(info.reference_display_field)
						: undefined,
					choiceType:
						typeof info?.choice_type === "number" ? info.choice_type : undefined,
					choices: choices && choices.length > 0 ? choices : undefined
				});
			}
		}
	} catch (error) {
		logger.debug("Column lookup failed; skipping schema checks", {
			table,
			error: getErrorMessage(error)
		});
	}
	cache.set(key, { at: Date.now(), columns });
	return columns;
}

export interface UnknownField {
	/** Field path as written in the query. */
	field: string;
	/** The segment that does not exist. */
	segment: string;
	/** Table the segment was looked up on. */
	table: string;
}

/** Hard cap on dot-walk hops followed, to keep lookups bounded. */
const MAX_HOPS = 3;

/**
 * Field names in `query` that do not exist on `table`, following dot-walks
 * through reference columns. Segments whose table cannot be resolved are
 * not reported (unknown is not the same as wrong).
 */
export async function findUnknownQueryFields(
	table: string,
	query: string,
	instanceUrl?: string
): Promise<UnknownField[]> {
	const unknown: UnknownField[] = [];
	const seen = new Set<string>();
	for (const { field } of parseConditions(query)) {
		if (seen.has(field)) continue;
		seen.add(field);
		let current = table;
		const segments = field.split(".");
		for (let i = 0; i < segments.length && i <= MAX_HOPS; i++) {
			const columns = await getTableColumns(current, instanceUrl);
			if (!columns) break;
			const column = columns.get(segments[i]);
			if (!column) {
				unknown.push({ field, segment: segments[i], table: current });
				break;
			}
			if (!column.reference) break;
			current = column.reference;
		}
	}
	return unknown;
}

/** Journal columns (work_notes, comments) never echo their value back. */
export function isJournalType(internalType: string | undefined): boolean {
	return internalType === "journal" || internalType === "journal_input";
}
