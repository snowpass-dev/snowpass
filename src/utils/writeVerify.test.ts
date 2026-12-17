/**
 * writeVerify unit tests. Cases mirror what a live instance did when a
 * write was partly ignored.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const getTableRecords = vi.fn();
vi.mock("../services/table/tableGet.js", () => ({
	getTableRecords: (...args: unknown[]) => getTableRecords(...args)
}));
vi.mock("../services/table/tableMetadata.js", () => ({ getTableMetadata: vi.fn() }));

import { verifyWrite } from "./writeVerify.js";
import type { ColumnMap } from "./tableSchema.js";

function cols(spec: Record<string, string>): ColumnMap {
	return new Map(
		Object.entries(spec).map(([name, internalType]) => [name, { name, internalType }])
	);
}

const COLUMNS = cols({
	short_description: "string",
	sys_created_on: "glide_date_time",
	work_notes: "journal_input",
	comments: "journal",
	priority: "integer",
	caller_id: "reference",
	active: "boolean"
});

describe("verifyWrite", () => {
	beforeEach(() => vi.clearAllMocks());

	it("verifies a write that stored everything as sent", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { short_description: "x", priority: 2, active: true },
			saved: { short_description: "x", priority: "2", active: "true" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(true);
		expect(result.warning).toBeUndefined();
	});

	it("reports a field that does not exist on the table", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { short_description: "x", zz_bogus: "y" },
			saved: { short_description: "x" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(false);
		expect(result.ignored).toEqual(["zz_bogus"]);
		expect(result.warning).toContain("zz_bogus is not a field on incident");
	});

	it("reports a read-only field that kept its old value", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { sys_created_on: "2000-01-01 00:00:00" },
			saved: { sys_created_on: "2026-12-17 03:59:44" },
			columns: COLUMNS
		});
		expect(result.changed[0]).toMatchObject({
			field: "sys_created_on",
			stored: "2026-12-17 03:59:44"
		});
	});

	it("accepts a date sent without a time", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { sys_created_on: "2026-12-17" },
			saved: { sys_created_on: "2026-12-17 00:00:00" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(true);
	});

	it("reads reference values from {link, value} objects", async () => {
		const id = "b".repeat(32);
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { caller_id: id },
			saved: { caller_id: { link: "https://x/api", value: id } },
			columns: COLUMNS
		});
		expect(result.verified).toBe(true);
	});

	it("explains a reference set by display value", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { caller_id: "Abel Tuter" },
			saved: { caller_id: { value: "c".repeat(32) } },
			columns: COLUMNS
		});
		expect(result.changed[0].note).toContain("sys_id");
	});

	it("checks journal fields in sys_journal_field instead of the empty echo", async () => {
		getTableRecords.mockResolvedValue([{ value: "probe note" }]);
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { work_notes: "probe note" },
			saved: { work_notes: "" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(true);
		expect(result.journal).toEqual([{ field: "work_notes", recorded: true }]);
		expect(getTableRecords.mock.calls[0][1].sysparm_query).toContain(
			`element_id=${"a".repeat(32)}^element=work_notes`
		);
	});

	it("reports a journal entry that was not recorded", async () => {
		getTableRecords.mockResolvedValue([]);
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { comments: "hello" },
			saved: { comments: "" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(false);
		expect(result.warning).toContain("No comments entry");
	});

	it("treats a failed journal lookup as unknown, not as a failure", async () => {
		getTableRecords.mockRejectedValue(new Error("403"));
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { comments: "hello" },
			saved: { comments: "" },
			columns: COLUMNS
		});
		expect(result.verified).toBe(true);
		expect(result.journal[0].recorded).toBe("unknown");
	});

	it("still catches dropped fields when the schema is unavailable", async () => {
		const result = await verifyWrite({
			table: "incident",
			sysId: "a".repeat(32),
			sent: { short_description: "x", zz_bogus: "y" },
			saved: { short_description: "x" },
			columns: null
		});
		expect(result.ignored).toEqual(["zz_bogus"]);
	});
});
