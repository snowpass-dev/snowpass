/**
 * attachmentTarget unit tests
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const getTableRecords = vi.fn();
vi.mock("../../services/index.js", () => ({
	getTableRecords: (...a: unknown[]) => getTableRecords(...a)
}));

import { attachmentTargetProblem, sizeMismatch } from "./attachmentTarget.js";

describe("attachmentTargetProblem", () => {
	beforeEach(() => vi.clearAllMocks());

	it("accepts an existing record", async () => {
		getTableRecords.mockResolvedValue([{ sys_id: "a" }]);
		expect(await attachmentTargetProblem("incident", "a")).toBeNull();
	});

	it("refuses a record that does not exist", async () => {
		getTableRecords.mockResolvedValue([]);
		expect(await attachmentTargetProblem("incident", "a")).toContain("has no record a");
	});

	it("refuses a table that does not exist", async () => {
		getTableRecords.mockRejectedValue(new Error("ServiceNow API error: 400 - Invalid table zz"));
		expect(await attachmentTargetProblem("zz", "a")).toContain('"zz" is not a table');
	});

	it("lets other failures through to the upload", async () => {
		getTableRecords.mockRejectedValue(new Error("ServiceNow API error: 403"));
		expect(await attachmentTargetProblem("incident", "a")).toBeNull();
	});
});

describe("sizeMismatch", () => {
	it("flags a stored size that differs", () => {
		expect(sizeMismatch(43, { size_bytes: "40" })).toContain("stored 40 bytes but 43");
		expect(sizeMismatch(43, { size_bytes: "43" })).toBeUndefined();
		expect(sizeMismatch(43, {})).toBeUndefined();
	});
});
