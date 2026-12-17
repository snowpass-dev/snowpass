/**
 * Instance-family parsing — pure helper units.
 *
 * Thin by design: the tool-handler seam (getInstanceInfo.test.ts) verifies
 * the same parsing end-to-end from tool args to response.
 */
import { describe, it, expect } from "vitest";
import { parseInstanceFamily } from "./instanceFamily.js";

describe("parseInstanceFamily", () => {
	it("combines the build name with the patch extracted from the build tag", () => {
		expect(
			parseInstanceFamily("Australia", "glide-australia-02-11-2026__patch5-07-20-2026")
		).toBe("Australia Patch 5");
	});

	it("reads the release name out of a long glide- style build name", () => {
		expect(
			parseInstanceFamily("glide-australia-02-11-2026", "glide-australia-02-11-2026__patch5-07-20-2026")
		).toBe("Australia Patch 5");
	});

	it("returns just the release name when the build tag carries no patch", () => {
		expect(parseInstanceFamily("Australia", "glide-australia-02-11-2026")).toBe("Australia");
		expect(parseInstanceFamily("glide-xanadu-11-04-2026", "glide-xanadu-11-04-2026")).toBe("Xanadu");
	});

	it("falls back to the build tag for the release name when the build name is absent", () => {
		expect(parseInstanceFamily(null, "glide-australia-02-11-2026__patch5-07-20-2026")).toBe(
			"Australia Patch 5"
		);
		expect(parseInstanceFamily(undefined, "glide-australia-02-11-2026")).toBe("Australia");
	});

	it("normalizes casing so the family reads as prose", () => {
		expect(parseInstanceFamily("australia", "glide-australia-02-11-2026__patch5-07-20-2026")).toBe(
			"Australia Patch 5"
		);
	});

	it("handles multi-digit patches", () => {
		expect(parseInstanceFamily("Tokyo", "glide-tokyo-08-14-2025__patch12-10-01-2025")).toBe(
			"Tokyo Patch 12"
		);
	});

	it("keeps an unparseable build name verbatim", () => {
		expect(parseInstanceFamily("1.2.3", null)).toBe("1.2.3");
	});

	it("returns null when neither property carries a usable value", () => {
		expect(parseInstanceFamily(null, null)).toBeNull();
		expect(parseInstanceFamily("", "")).toBeNull();
		expect(parseInstanceFamily("   ", "   ")).toBeNull();
	});
});
