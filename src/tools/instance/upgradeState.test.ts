/**
 * Pure-helper tests for the upgrade-state derivation.
 *
 * Seam: the glide.war / glide.war.assigned comparison and its note text. No
 * I/O — the two values arrive as plain strings.
 */
import { describe, it, expect } from "vitest";
import { parseUpgradeState, upgradeStateNote, type UpgradeState } from "./upgradeState.js";

/** The real filename shape ServiceNow writes, including the `.zip` suffix. */
const WAR = "glide-australia-02-11-2026__patch5w39-09-18-2026_09-23-2026_1511.zip";

describe("parseUpgradeState", () => {
	it("reports in-sync when both WAR properties carry the same value", () => {
		expect(parseUpgradeState(WAR, WAR)).toBe("in-sync");
	});

	it("reports mismatch when both are present and differ", () => {
		expect(
			parseUpgradeState("glide-australia-02-11-2026_09-18-2026_1511.zip", WAR)
		).toBe("mismatch");
	});

	it("treats a real difference in one filename as a mismatch", () => {
		// A hotfix build of the same family is a different WAR, not the same one.
		expect(parseUpgradeState("glide-australia-02-11-2026__patch5w39-09-18-2026.zip", WAR)).toBe(
			"mismatch"
		);
	});

	it("reports partial when only one property is present", () => {
		expect(parseUpgradeState(WAR, null)).toBe("partial");
		expect(parseUpgradeState(null, WAR)).toBe("partial");
		expect(parseUpgradeState(WAR, undefined)).toBe("partial");
		expect(parseUpgradeState(undefined, WAR)).toBe("partial");
	});

	it("reports unknown when neither property was returned", () => {
		expect(parseUpgradeState(null, null)).toBe("unknown");
		expect(parseUpgradeState(undefined, undefined)).toBe("unknown");
		expect(parseUpgradeState()).toBe("unknown");
	});

	it("does not treat an empty string as a value", () => {
		// sys_properties rows can carry "" — that is absent, not a match.
		expect(parseUpgradeState("", "")).toBe("unknown");
		expect(parseUpgradeState(WAR, "")).toBe("partial");
	});

	it("reads the real values from each observed dev instance as in-sync", () => {
		// Captured from live instances; every one of them settled cleanly.
		const observed: Array<[string, string]> = [
			[
				"glide-yokohama-12-18-2024__patch13-hotfix4-07-01-2026_07-02-2026_1226.zip",
				"glide-yokohama-12-18-2024__patch13-hotfix4-07-01-2026_07-02-2026_1226.zip"
			],
			["glide-trackjanus-02-19-2026_09-23-2026_2300.zip", "glide-trackjanus-02-19-2026_09-23-2026_2300.zip"],
			[WAR, WAR]
		];

		for (const [war, assigned] of observed) {
			expect(parseUpgradeState(war, assigned)).toBe("in-sync");
		}
	});
});

describe("upgradeStateNote", () => {
	const STATES: UpgradeState[] = ["in-sync", "mismatch", "partial", "unknown"];

	it("returns a non-empty explanation for every state", () => {
		for (const state of STATES) {
			expect(upgradeStateNote(state)).toBeTruthy();
		}
	});

	it("says an upgrade in flight OR a rollback, never just one", () => {
		// The two properties genuinely cannot distinguish these; the note must
		// not over-claim.
		const note = upgradeStateNote("mismatch");
		expect(note).toMatch(/in flight/i);
		expect(note).toMatch(/rolled back/i);
		expect(note).toMatch(/cannot distinguish/i);
	});

	it("points an in-sync instance at no pending upgrade", () => {
		expect(upgradeStateNote("in-sync")).toMatch(/no upgrade is in flight/i);
	});
});
