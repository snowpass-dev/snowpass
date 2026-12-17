/**
 * Field diff helper unit tests
 */
import { describe, it, expect } from "vitest";
import { capPreviewRecord, diffFields } from "./preview.js";

describe("diffFields", () => {
	it("omits fields the caller is not changing", () => {
		const changes = diffFields(
			{ short_description: "Old", state: "1" },
			{ short_description: "Old", state: "2" }
		);

		expect(changes).toEqual({ state: { before: "1", after: "2" } });
	});

	it("reports the before and after value of a changed field", () => {
		const changes = diffFields({ state: "1" }, { state: "3" });

		expect(changes.state.before).toBe("1");
		expect(changes.state.after).toBe("3");
	});

	it("reports before as null for a field absent from the current record", () => {
		const changes = diffFields({}, { assigned_to: "user_1" });

		expect(changes).toEqual({ assigned_to: { before: null, after: "user_1" } });
	});

	it("compares arrays structurally", () => {
		const changes = diffFields({ tags: ["a", "b"] }, { tags: ["a", "b"] });

		expect(changes).toEqual({});
	});

	it("compares objects structurally", () => {
		const changes = diffFields(
			{ meta: { a: 1, b: [2, 3] } },
			{ meta: { a: 1, b: [2, 3] } }
		);

		expect(changes).toEqual({});
	});

	it("reports a change when an array's content differs", () => {
		const changes = diffFields({ tags: ["a", "b"] }, { tags: ["a", "c"] });

		expect(changes).toEqual({ tags: { before: ["a", "b"], after: ["a", "c"] } });
	});
});

describe("capPreviewRecord", () => {
	it("keeps short values intact", () => {
		const record = { sys_id: "abc123", state: "1" };

		expect(capPreviewRecord(record)).toEqual(record);
	});

	it("truncates long strings with an ellipsis", () => {
		const capped = capPreviewRecord({ description: "x".repeat(2000) });

		expect((capped.description as string).length).toBeLessThan(100);
		expect(capped.description as string).toMatch(/…$/);
	});

	it("keeps the serialized record under the budget", () => {
		const record = Object.fromEntries(
			Array.from({ length: 12 }, (_, i) => [`field_${i}`, "y".repeat(200)])
		);

		const serialized = JSON.stringify(capPreviewRecord(record));

		expect(serialized.length).toBeLessThanOrEqual(500);
	});
});
