/**
 * Shared pagination/ordering helper — pure-helper seam.
 *
 * These tests are the specification of the canonical record-listing contract:
 * defaults, clamping-with-a-note, ORDERBY/ORDERBYDESC mapping, response
 * metadata, and the ~30KB size guard.
 */
import { describe, it, expect } from "vitest";
import {
	DEFAULT_PAGE_LIMIT,
	MAX_PAGE_LIMIT,
	MAX_LIST_RESPONSE_BYTES,
	normalizePagination,
	normalizeOrderBy,
	normalizeFields,
	buildListParams,
	buildPaginationMeta,
	buildListResponse,
	formatListResponse
} from "./pagination.js";

describe("normalizePagination", () => {
	it("defaults to offset 0 and limit 20 with no notes", () => {
		expect(normalizePagination()).toEqual({
			offset: 0,
			limit: DEFAULT_PAGE_LIMIT,
			notes: []
		});
		expect(DEFAULT_PAGE_LIMIT).toBe(20);
		expect(MAX_PAGE_LIMIT).toBe(100);
	});

	it("clamps a limit above the maximum to 100 and reports a note instead of erroring", () => {
		const result = normalizePagination({ limit: 500 });

		expect(result.limit).toBe(100);
		expect(result.notes).toHaveLength(1);
		expect(result.notes[0]).toContain("500");
		expect(result.notes[0]).toContain("100");
	});

	it("keeps a limit within the allowed range untouched", () => {
		expect(normalizePagination({ limit: 50 })).toEqual({
			offset: 0,
			limit: 50,
			notes: []
		});
		expect(normalizePagination({ limit: 100 })).toEqual({
			offset: 0,
			limit: 100,
			notes: []
		});
	});

	it("clamps a non-positive limit to 1 with a note", () => {
		const zero = normalizePagination({ limit: 0 });
		expect(zero.limit).toBe(1);
		expect(zero.notes).toHaveLength(1);

		const negative = normalizePagination({ limit: -5 });
		expect(negative.limit).toBe(1);
		expect(negative.notes).toHaveLength(1);
	});

	it("falls back to the default limit for a non-numeric value with a note", () => {
		const result = normalizePagination({ limit: Number.NaN });

		expect(result.limit).toBe(DEFAULT_PAGE_LIMIT);
		expect(result.notes).toHaveLength(1);
	});

	it("clamps a negative offset to 0 with a note", () => {
		const result = normalizePagination({ offset: -10 });

		expect(result.offset).toBe(0);
		expect(result.notes).toHaveLength(1);
	});

	it("floors a fractional offset", () => {
		expect(normalizePagination({ offset: 7.9 }).offset).toBe(7);
	});
});

describe("normalizeOrderBy", () => {
	it("defaults to ascending", () => {
		expect(normalizeOrderBy("sys_updated_on")).toEqual({
			field: "sys_updated_on",
			dir: "asc"
		});
	});

	it("honors an explicit descending direction", () => {
		expect(normalizeOrderBy("sys_updated_on", "desc")).toEqual({
			field: "sys_updated_on",
			dir: "desc"
		});
	});

	it("treats an unknown direction as ascending", () => {
		expect(normalizeOrderBy("sys_updated_on", "sideways").dir).toBe("asc");
	});

	it("treats a field ending in DESC as a literal field name (legacy suffix removed)", () => {
		expect(normalizeOrderBy("sys_updated_onDESC")).toEqual({
			field: "sys_updated_onDESC",
			dir: "asc"
		});
	});

	it("lets an explicit direction win over a field ending in DESC", () => {
		expect(normalizeOrderBy("sys_updated_onDESC", "asc")).toEqual({
			field: "sys_updated_onDESC",
			dir: "asc"
		});
		expect(normalizeOrderBy("sys_updated_onDESC", "desc")).toEqual({
			field: "sys_updated_onDESC",
			dir: "desc"
		});
	});

	it("returns no field when order_by is missing or blank", () => {
		expect(normalizeOrderBy(undefined).field).toBeUndefined();
		expect(normalizeOrderBy("   ").field).toBeUndefined();
	});

	it("does not mistake a field ending in lowercase desc for the legacy suffix", () => {
		expect(normalizeOrderBy("u_desc")).toEqual({ field: "u_desc", dir: "asc" });
	});
});

describe("buildListParams", () => {
	it("always carries sysparm_limit and sysparm_offset", () => {
		const { params } = buildListParams();

		expect(params.sysparm_limit).toBe("20");
		expect(params.sysparm_offset).toBe("0");
		// A bare sys_id order keeps offset paging deterministic.
		expect(params.sysparm_query).toBe("ORDERBYsys_id");
		expect(params.sysparm_fields).toBeUndefined();
	});

	it("ends every ordering with a sys_id tiebreaker, once", () => {
		expect(buildListParams({ order_by: "priority" }).params.sysparm_query).toBe(
			"ORDERBYpriority^ORDERBYsys_id"
		);
		expect(buildListParams({ query: "active=true^ORDERBYstate" }).params.sysparm_query).toBe(
			"active=true^ORDERBYstate^ORDERBYsys_id"
		);
		expect(buildListParams({ order_by: "sys_id", order_dir: "desc" }).params.sysparm_query).toBe(
			"ORDERBYDESCsys_id"
		);
	});

	it("notes that deep offsets drift and suggests keyset paging", () => {
		const { page } = buildListParams({ offset: 20000 });
		expect(page.notes.join(" ")).toContain("sys_id>LAST");
	});

	it("carries the requested offset and the clamped limit", () => {
		const { params, page } = buildListParams({ offset: 40, limit: 500 });

		expect(params.sysparm_offset).toBe("40");
		expect(params.sysparm_limit).toBe("100");
		expect(page.offset).toBe(40);
		expect(page.limit).toBe(100);
		expect(page.notes).toHaveLength(1);
	});

	it("maps order_by to ORDERBY appended to the query", () => {
		const { params } = buildListParams({ query: "state=1", order_by: "sys_updated_on" });

		expect(params.sysparm_query).toBe("state=1^ORDERBYsys_updated_on^ORDERBYsys_id");
	});

	it("maps order_by + order_dir desc to ORDERBYDESC appended to the query", () => {
		const { params } = buildListParams({
			query: "state=1",
			order_by: "sys_updated_on",
			order_dir: "desc"
		});

		expect(params.sysparm_query).toBe("state=1^ORDERBYDESCsys_updated_on^ORDERBYsys_id");
	});

	it("emits a standalone ordering clause when no query is given", () => {
		const { params } = buildListParams({ order_by: "number", order_dir: "desc" });

		expect(params.sysparm_query).toBe("ORDERBYDESCnumber^ORDERBYsys_id");
	});

	it("keeps ordering off the wire when order_by is absent", () => {
		const { params } = buildListParams({ query: "state=1", order_dir: "desc" });

		expect(params.sysparm_query).toBe("state=1^ORDERBYsys_id");
	});

	it("passes fields through to sysparm_fields and skips blanks", () => {
		expect(buildListParams({ fields: " sys_id,number " }).params.sysparm_fields).toBe(
			"sys_id,number"
		);
		expect(buildListParams({ fields: "   " }).params.sysparm_fields).toBeUndefined();
	});

	it("drops blank entries and trims each field in a malformed list", () => {
		expect(buildListParams({ fields: " number, ,state,, " }).params.sysparm_fields).toBe(
			"number,state"
		);
		expect(buildListParams({ fields: " , ,, " }).params.sysparm_fields).toBeUndefined();
	});
});

describe("normalizeFields", () => {
	it("returns undefined when fields is omitted", () => {
		expect(normalizeFields(undefined)).toBeUndefined();
	});

	it("keeps a single field", () => {
		expect(normalizeFields("number")).toBe("number");
	});

	it("trims entries and drops blanks from a malformed list", () => {
		expect(normalizeFields(" number , ,short_description,,state, ")).toBe(
			"number,short_description,state"
		);
	});

	it("returns undefined for a list with no usable entries", () => {
		expect(normalizeFields("")).toBeUndefined();
		expect(normalizeFields("  ")).toBeUndefined();
		expect(normalizeFields(" , ,, ")).toBeUndefined();
	});
});

describe("buildPaginationMeta", () => {
	it("signals the next page when the page came back full", () => {
		expect(
			buildPaginationMeta({ offset: 40, limit: 10, returned: 10 })
		).toEqual({
			returned: 10,
			offset: 40,
			limit: 10,
			hasMore: true,
			nextOffset: 50
		});
	});

	it("ends pagination when the page came back short", () => {
		expect(buildPaginationMeta({ offset: 0, limit: 20, returned: 7 })).toEqual({
			returned: 7,
			offset: 0,
			limit: 20,
			hasMore: false,
			nextOffset: null
		});
	});

	it("ends pagination for an empty page", () => {
		expect(buildPaginationMeta({ offset: 60, limit: 20, returned: 0 })).toEqual({
			returned: 0,
			offset: 60,
			limit: 20,
			hasMore: false,
			nextOffset: null
		});
	});

	it("keeps hasMore when more records are known to exist below the limit", () => {
		expect(
			buildPaginationMeta({ offset: 0, limit: 20, returned: 3, definitelyMore: true })
		).toEqual({
			returned: 3,
			offset: 0,
			limit: 20,
			hasMore: true,
			nextOffset: 3
		});
	});

	it("carries notes into the metadata only when present", () => {
		expect(buildPaginationMeta({ offset: 0, limit: 20, returned: 1 }).notes).toBeUndefined();

		const withNote = buildPaginationMeta({
			offset: 0,
			limit: 20,
			returned: 1,
			notes: ["limit 500 clamped to the maximum of 100"]
		});
		expect(withNote.notes).toEqual(["limit 500 clamped to the maximum of 100"]);
	});
});

function oversizedDataset(count: number, payloadSize = 400) {
	return Array.from({ length: count }, (_, i) => ({
		sys_id: `sys${String(i).padStart(4, "0")}`,
		number: `INC00${String(1000 + i)}`,
		payload: "x".repeat(payloadSize)
	}));
}

describe("buildListResponse", () => {
	const page = { offset: 0, limit: 20, notes: [] as string[] };

	it("returns every record with metadata when the response is small enough", () => {
		const records = oversizedDataset(3, 20);

		const response = buildListResponse(records, page);

		expect(response.records).toHaveLength(3);
		expect(response.meta).toEqual({
			returned: 3,
			offset: 0,
			limit: 20,
			hasMore: false,
			nextOffset: null
		});
	});

	it("keeps the first records and adds a re-query hint when the response exceeds ~30KB", () => {
		const records = oversizedDataset(100);
		const response = buildListResponse(records, page);

		expect(response.records.length).toBeGreaterThan(0);
		expect(response.records.length).toBeLessThan(100);
		expect(response.records[0]).toEqual(records[0]);

		const text = JSON.stringify(response, null, 2);
		expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_LIST_RESPONSE_BYTES);

		const hint = response.meta.notes?.find((note) => note.includes("fields"));
		expect(hint).toBeDefined();
		expect(hint).toContain("limit");

		// Pagination metadata reflects what was actually returned, and points at the rest.
		expect(response.meta.returned).toBe(response.records.length);
		expect(response.meta.hasMore).toBe(true);
		expect(response.meta.nextOffset).toBe(response.records.length);
	});

	it("keeps at least one record when a single record alone is oversized", () => {
		const record = { sys_id: "big", payload: "x".repeat(MAX_LIST_RESPONSE_BYTES) };
		const response = buildListResponse([record], page);

		expect(response.records).toHaveLength(1);
		expect(response.records[0]).toEqual(record);
		expect(response.meta.notes?.some((note) => note.includes("fields"))).toBe(true);
	});

	it("preserves clamp notes alongside the size-guard hint", () => {
		const response = buildListResponse(oversizedDataset(100), {
			offset: 0,
			limit: 500,
			notes: normalizePagination({ limit: 500 }).notes
		});

		expect(response.meta.notes?.some((note) => note.includes("500"))).toBe(true);
		expect(response.meta.notes?.some((note) => note.includes("fields"))).toBe(true);
		expect(response.meta.limit).toBe(500);
	});

	it("treats a non-array payload as an empty page", () => {
		expect(buildListResponse(undefined, page).records).toEqual([]);
		expect(buildListResponse("broken", page).records).toEqual([]);
	});
});

describe("formatListResponse", () => {
	it("serializes the response envelope as pretty-printed JSON", () => {
		const text = formatListResponse([{ sys_id: "a" }], {
			offset: 0,
			limit: 20,
			notes: []
		});

		const parsed = JSON.parse(text);
		expect(parsed.records).toEqual([{ sys_id: "a" }]);
		expect(parsed.meta.returned).toBe(1);
		expect(text).toContain("\n");
	});
});