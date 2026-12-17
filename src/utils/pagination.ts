/**
 * Shared pagination & ordering contract for record-listing tools.
 *
 * Pure logic only — no I/O: param building and response shaping live here so
 * every record-listing tool speaks the same contract (services do the I/O,
 * tools are schema + orchestration only).
 *
 * Contract:
 * - Inputs: `offset` (default 0), `limit` (default 20, clamped to 100 with a
 *   note in metadata — never an error), `order_by` + `order_dir` mapped to
 *   `ORDERBY`/`ORDERBYDESC` appended to the encoded query.
 * - Response metadata: `{ returned, offset, limit, hasMore, nextOffset }`.
 *   `total` is deliberately absent — it would force a second query.
 * - Size guard: an oversized (~30KB serialized) response returns the first
 *   records that fit plus a hint to re-query with `fields` or a smaller
 *   `limit`. No temp files.
 */

/** Default page size when the caller does not ask for one. */
export const DEFAULT_PAGE_LIMIT = 20;

/** Hard upper bound for `limit`; larger values are clamped with a note. */
export const MAX_PAGE_LIMIT = 100;

/** Serialized responses above this size are trimmed by the size guard. */
export const MAX_LIST_RESPONSE_BYTES = 30 * 1024;

/** Appended to metadata when a response hits the size guard. */
export const SIZE_GUARD_HINT =
	"Response exceeded the ~30KB size limit; only the records that fit are shown. " +
	"Re-query with a `fields` selection or a smaller `limit` to get the rest.";

export type OrderDir = "asc" | "desc";

export interface PaginationInput {
	offset?: number;
	limit?: number;
}

export interface NormalizedPagination {
	offset: number;
	limit: number;
	/** Clamping/normalization notes to surface in response metadata. */
	notes: string[];
}

/**
 * Clamp raw pagination inputs into the canonical range.
 *
 * Never throws: an oversized or nonsensical `limit`/`offset` comes back clamped
 * plus a note explaining what happened.
 */
export function normalizePagination(input: PaginationInput = {}): NormalizedPagination {
	const notes: string[] = [];

	let offset = 0;
	if (input.offset != null) {
		const raw = Number(input.offset);
		const safe = Number.isFinite(raw) ? Math.floor(raw) : 0;
		offset = Math.max(0, safe);
		if (offset !== safe) {
			notes.push(`offset ${String(input.offset)} clamped to 0.`);
		}
	}

	let limit = DEFAULT_PAGE_LIMIT;
	if (input.limit != null) {
		const raw = Number(input.limit);
		if (!Number.isFinite(raw)) {
			notes.push(
				`limit ${String(input.limit)} is not a number; using ${DEFAULT_PAGE_LIMIT}.`
			);
		} else {
			const floored = Math.floor(raw);
			if (floored < 1) {
				limit = 1;
				notes.push(`limit ${floored} clamped to 1.`);
			} else if (floored > MAX_PAGE_LIMIT) {
				limit = MAX_PAGE_LIMIT;
				notes.push(`limit ${floored} clamped to the maximum of ${MAX_PAGE_LIMIT}.`);
			} else {
				limit = floored;
			}
		}
	}

	return { offset, limit, notes };
}

export interface OrderSpec {
	field?: string;
	dir: OrderDir;
}

/**
 * Resolve `order_by` + `order_dir` into a field and direction.
 *
 * The `order_by` parameter is a plain field name; direction comes ONLY from
 * `order_dir` (default "asc"). The legacy `fieldDESC` suffix convention was
 * removed with the pagination rollout (#160) — a field whose name happens to
 * end in "DESC" is passed through literally.
 */
export function normalizeOrderBy(order_by?: string, order_dir?: string): OrderSpec {
	const rawField = typeof order_by === "string" ? order_by.trim() : "";
	const explicitDir: OrderDir | undefined =
		order_dir === "asc" || order_dir === "desc" ? order_dir : undefined;

	const field = rawField;
	const dir: OrderDir = explicitDir ?? "asc";

	return field ? { field, dir } : { dir };
}

/**
 * Normalize a comma-separated field list: trim each entry and drop blanks, so
 * " number, ,state, " becomes "number,state". Returns undefined when nothing is left.
 */
export function normalizeFields(fields?: string): string | undefined {
	if (typeof fields !== "string") {
		return undefined;
	}
	const list = fields
		.split(",")
		.map((field) => field.trim())
		.filter(Boolean);
	return list.length > 0 ? list.join(",") : undefined;
}

/** Offsets at or past this get a note recommending keyset paging. */
export const DEEP_OFFSET = 10_000;

export const DEEP_OFFSET_NOTE =
	"Deep offsets are slow and drift when rows are inserted or deleted between pages. " +
	"To walk a large table, filter on the last sys_id seen instead (query sys_id>LAST with order_by sys_id).";

const SYS_ID_ORDER = /(^|\^)ORDERBY(DESC)?sys_id(?=\^|$)/;

/**
 * Make offset paging deterministic by ending the ordering on sys_id.
 *
 * ServiceNow documents no default order, and ordering on a non-unique field
 * lets the database return ties in a different order on every page. Measured
 * on a live instance: paging 2,000 incidents by `ORDERBYpriority` returned
 * 431 rows twice (and so skipped 431 others); adding `^ORDERBYsys_id`
 * returned all 2,000 exactly once.
 */
export function withStableOrder(query: string): string {
	if (SYS_ID_ORDER.test(query)) return query;
	return query ? `${query}^ORDERBYsys_id` : "ORDERBYsys_id";
}

export interface ListRequestInput extends PaginationInput {
	query?: string;
	fields?: string;
	order_by?: string;
	order_dir?: string;
}

export interface PreparedListRequest {
	/** Query parameters to send to the Table API. */
	params: Record<string, string>;
	/** Normalized pagination to hand back to `buildListResponse`. */
	page: NormalizedPagination;
}

/**
 * Build the wire-level query parameters for a record-listing request.
 *
 * `sysparm_limit`/`sysparm_offset` are always present; ordering is appended to
 * the encoded query as `ORDERBY<field>` / `ORDERBYDESC<field>` after any
 * caller-supplied filter, and always ends with an `ORDERBYsys_id` tiebreaker
 * (see `withStableOrder`).
 */
export function buildListParams(input: ListRequestInput = {}): PreparedListRequest {
	const page = normalizePagination(input);
	const order = normalizeOrderBy(input.order_by, input.order_dir);

	const params: Record<string, string> = {
		sysparm_limit: String(page.limit),
		sysparm_offset: String(page.offset)
	};

	const query = typeof input.query === "string" ? input.query : "";
	const orderClause = order.field
		? `${order.dir === "desc" ? "ORDERBYDESC" : "ORDERBY"}${order.field}`
		: "";
	params.sysparm_query = withStableOrder([query, orderClause].filter(Boolean).join("^"));

	if (page.offset >= DEEP_OFFSET) {
		page.notes.push(DEEP_OFFSET_NOTE);
	}

	const fields = normalizeFields(input.fields);
	if (fields) {
		params.sysparm_fields = fields;
	}

	return { params, page };
}

export interface ListMeta {
	returned: number;
	offset: number;
	limit: number;
	hasMore: boolean;
	/** Where the next page starts, or `null` when this is the last page. */
	nextOffset: number | null;
	notes?: string[];
}

export interface ListResponse {
	records: unknown[];
	meta: ListMeta;
}

/**
 * Build the pagination metadata for a listing response.
 *
 * A full page (`returned === limit`) is treated as "maybe more": the next page
 * is requested and its empty/short result ends the walk. `definitelyMore` is
 * set by the size guard when records had to be dropped.
 */
export function buildPaginationMeta(args: {
	offset: number;
	returned: number;
	limit: number;
	definitelyMore?: boolean;
	notes?: string[];
}): ListMeta {
	const hasMore = Boolean(args.definitelyMore) || args.returned === args.limit;
	const meta: ListMeta = {
		returned: args.returned,
		offset: args.offset,
		limit: args.limit,
		hasMore,
		nextOffset: hasMore ? args.offset + args.returned : null
	};
	if (args.notes && args.notes.length > 0) {
		meta.notes = [...args.notes];
	}
	return meta;
}

function serializedBytes(response: ListResponse): number {
	return Buffer.byteLength(JSON.stringify(response, null, 2), "utf8");
}

/**
 * Shape records into the canonical listing envelope, applying the size guard.
 *
 * Metadata always reflects the records actually returned, so `nextOffset`
 * never skips records that were dropped for being too big.
 */
export function buildListResponse(records: unknown, page: NormalizedPagination): ListResponse {
	const source = Array.isArray(records) ? [...records] : [];
	const baseNotes = [...page.notes];

	const build = (kept: unknown[], definitelyMore: boolean, notes: string[]): ListResponse => ({
		records: kept,
		meta: buildPaginationMeta({
			offset: page.offset,
			limit: page.limit,
			returned: kept.length,
			definitelyMore,
			notes
		})
	});

	const full = build(source, false, baseNotes);
	if (serializedBytes(full) <= MAX_LIST_RESPONSE_BYTES) {
		return full;
	}

	// Size guard: keep the longest prefix that fits alongside the hint.
	const notesWithHint = [...baseNotes, SIZE_GUARD_HINT];
	let kept: unknown[] = [];
	for (const record of source) {
		const candidate = [...kept, record];
		if (serializedBytes(build(candidate, true, notesWithHint)) > MAX_LIST_RESPONSE_BYTES) {
			break;
		}
		kept = candidate;
	}
	if (kept.length === 0 && source.length > 0) {
		kept = [source[0]];
	}

	return build(kept, kept.length < source.length, notesWithHint);
}

/** The serialized tool payload: the canonical envelope as pretty-printed JSON. */
export function formatListResponse(records: unknown, page: NormalizedPagination): string {
	return JSON.stringify(buildListResponse(records, page), null, 2);
}
