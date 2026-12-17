/**
 * valueCheck unit tests. Cases mirror what a live instance did with choice
 * labels, invalid choices and references.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const getTableRecords = vi.fn();
vi.mock("../services/table/tableGet.js", () => ({
	getTableRecords: (...a: unknown[]) => getTableRecords(...a)
}));
vi.mock("../services/table/tableMetadata.js", () => ({ getTableMetadata: vi.fn() }));

import { checkWriteValues } from "./valueCheck.js";
import type { ColumnMap } from "./tableSchema.js";

const COLUMNS: ColumnMap = new Map([
	[
		"impact",
		{
			name: "impact",
			internalType: "integer",
			choiceType: 3,
			choices: [
				{ value: "1", label: "1 - High" },
				{ value: "2", label: "2 - Medium" },
				{ value: "3", label: "3 - Low" }
			]
		}
	],
	[
		"category",
		{
			name: "category",
			internalType: "string",
			choiceType: 1,
			choices: [
				{ value: "network", label: "Network" },
				{ value: "software", label: "Software" }
			]
		}
	],
	[
		"u_tag",
		{ name: "u_tag", internalType: "string", choiceType: 2, choices: [{ value: "a", label: "A" }] }
	],
	[
		"caller_id",
		{ name: "caller_id", internalType: "reference", reference: "sys_user", referenceDisplayField: "name" }
	],
	["short_description", { name: "short_description", internalType: "string" }]
]);

describe("checkWriteValues", () => {
	beforeEach(() => vi.clearAllMocks());

	it("passes valid values through untouched", async () => {
		const r = await checkWriteValues({ impact: "2", category: "network", short_description: "x" }, COLUMNS);
		expect(r.errors).toEqual([]);
		expect(r.data).toEqual({ impact: "2", category: "network", short_description: "x" });
	});

	it("maps an exact label to its value and says so", async () => {
		const r = await checkWriteValues({ category: "Network", impact: "1 - high" }, COLUMNS);
		expect(r.data).toMatchObject({ category: "network", impact: "1" });
		expect(r.notes.join(" ")).toContain('label "Network" sent as its value "network"');
	});

	it("refuses a value that is neither a value nor a label, listing the valid ones", async () => {
		const r = await checkWriteValues({ impact: "High" }, COLUMNS);
		expect(r.errors[0]).toContain('impact: "High" is not a valid choice');
		expect(r.errors[0]).toContain("1 (1 - High)");
	});

	it("leaves suggestion-type choices alone", async () => {
		const r = await checkWriteValues({ u_tag: "anything" }, COLUMNS);
		expect(r.errors).toEqual([]);
	});

	it("refuses a sys_id that matches no record", async () => {
		getTableRecords.mockResolvedValue([]);
		const r = await checkWriteValues({ caller_id: "0123456789abcdef0123456789abcdef" }, COLUMNS);
		expect(r.errors[0]).toContain("no sys_user record has sys_id");
	});

	it("accepts a sys_id that exists", async () => {
		getTableRecords.mockResolvedValue([{ sys_id: "x" }]);
		const r = await checkWriteValues({ caller_id: "0123456789abcdef0123456789abcdef" }, COLUMNS);
		expect(r.errors).toEqual([]);
	});

	it("checks a display value names exactly one record", async () => {
		getTableRecords.mockResolvedValueOnce([]);
		expect((await checkWriteValues({ caller_id: "Nobody" }, COLUMNS)).errors[0]).toContain(
			'no sys_user record has name "Nobody"'
		);
		getTableRecords.mockResolvedValueOnce([{ sys_id: "1" }, { sys_id: "2" }]);
		expect((await checkWriteValues({ caller_id: "John Smith" }, COLUMNS)).errors[0]).toContain(
			"more than one sys_user record"
		);
		getTableRecords.mockResolvedValueOnce([{ sys_id: "62826bf03710200044e0bfc8bcbe5df1" }]);
		const ok = await checkWriteValues({ caller_id: "Abel Tuter" }, COLUMNS);
		expect(ok.errors).toEqual([]);
		expect(ok.data.caller_id).toBe("62826bf03710200044e0bfc8bcbe5df1");
		expect(ok.notes[0]).toContain('"Abel Tuter" sent as sys_user');
	});

	it("does not block a write when the lookup itself fails", async () => {
		getTableRecords.mockRejectedValue(new Error("403"));
		const r = await checkWriteValues({ caller_id: "Abel Tuter" }, COLUMNS);
		expect(r.errors).toEqual([]);
	});

	it("does nothing without a schema", async () => {
		const r = await checkWriteValues({ impact: "High" }, null);
		expect(r.errors).toEqual([]);
	});
});
