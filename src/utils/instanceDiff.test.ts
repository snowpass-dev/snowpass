import { describe, expect, it } from "vitest";
import { normalizePagination } from "./pagination.js";
import { buildCompareResponse, setDiff } from "./instanceDiff.js";

describe("setDiff", () => {
	it("returns only-in rows and per-field changes using the default sys_id key", () => {
		const result = setDiff(
			[
				{ sys_id: "same", name: "Policy", active: false },
				{ sys_id: "a-only", name: "A only", active: true }
			],
			[
				{ sys_id: "same", name: "Policy", active: true },
				{ sys_id: "b-only", name: "B only", active: false }
			]
		);

		expect(result.onlyInA).toEqual([{ sys_id: "a-only", name: "A only", active: true }]);
		expect(result.onlyInB).toEqual([{ sys_id: "b-only", name: "B only", active: false }]);
		expect(result.changed).toEqual([
			{
				key: "same",
				changes: { active: { old: false, new: true } }
			}
		]);
		expect(result.counts).toEqual({ onlyInA: 1, onlyInB: 1, changed: 1 });
	});

	it("matches promoted records with a custom natural key and reports business-field drift", () => {
		const result = setDiff(
			[
				{ sys_id: "dev-id", name: "approval-policy", value: "one" },
				{ sys_id: "dev-only", name: "dev-only" }
			],
			[
				{ sys_id: "prod-id", name: "approval-policy", value: "two" },
				{ sys_id: "prod-only", name: "prod-only" }
			],
			"name"
		);

		expect(result.onlyInA).toHaveLength(1);
		expect(result.onlyInB).toHaveLength(1);
		expect(result.changed).toEqual([
			{
				key: "approval-policy",
				changes: { value: { old: "one", new: "two" } }
			}
		]);
	});

	it("retains duplicate match keys as one-for-one matches plus only-in rows", () => {
		const result = setDiff(
			[
				{ name: "duplicate", value: "first" },
				{ name: "duplicate", value: "second" }
			],
			[{ name: "duplicate", value: "second" }],
			"name"
		);

		expect(result.onlyInA).toEqual([{ name: "duplicate", value: "first" }]);
		expect(result.onlyInB).toEqual([]);
		expect(result.changed).toEqual([]);
	});

	it("does not match records when the requested match field is absent", () => {
		const result = setDiff([{ name: "one" }], [{ name: "two" }], "number");

		expect(result.onlyInA).toEqual([{ name: "one" }]);
		expect(result.onlyInB).toEqual([{ name: "two" }]);
		expect(result.changed).toEqual([]);
	});
});

describe("buildCompareResponse", () => {
	it("keeps full counts while the shared size guard trims oversized rows", () => {
		const largeValue = "x".repeat(2_000);
		const records = Array.from({ length: 20 }, (_, index) => ({
			sys_id: `a-${index}`,
			value: largeValue
		}));
		const result = buildCompareResponse(setDiff(records, []), normalizePagination({ limit: 20 }));

		expect(result.counts).toEqual({ onlyInA: 20, onlyInB: 0, changed: 0 });
		expect(result.onlyInA.length).toBeLessThan(20);
		expect(result.meta.notes).toEqual(
			expect.arrayContaining([expect.stringContaining("fields"), expect.stringContaining("smaller `limit`")])
		);
	});
});
