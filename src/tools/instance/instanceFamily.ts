/**
 * Pure helpers for deriving an instance's release "family" from its
 * `sys_properties` — no I/O, verified end-to-end by `getInstanceInfo.test.ts`.
 *
 * Family = release name (from `glide.buildname`) + the patch number
 * regex-extracted from `glide.buildtag`:
 *   `glide-australia-02-11-2026__patch5-07-20-2026` → "Australia Patch 5"
 */

/**
 * Normalize one of the raw property values ("Australia",
 * "glide-australia-02-11-2026", …) into a prose release name ("Australia").
 * Returns null when the value carries no leading name.
 */
function releaseName(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	// "glide-australia-02-11-2026" / "glide-australia" → "australia-02-11-2026"
	const base = value.trim().replace(/^glide[-_]/i, "");
	// Leading name only: letters (plus _ / space separated words); stops
	// before the date/patch suffix ("australia-02-11-…", "australia__patch5…").
	const match = base.match(/^([A-Za-z]+(?:[ _-][A-Za-z]+)*)/);
	if (!match) return null;
	const name = match[1]
		.split(/[ _-]+/)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join(" ");
	return name || null;
}

/** Patch number carried by the build tag (`…__patch5-…`), null when absent. */
function patchNumber(buildTag: string | null | undefined): string | null {
	if (typeof buildTag !== "string") return null;
	return /[_-]patch(\d+)/i.exec(buildTag)?.[1] ?? null;
}

/**
 * Derive the instance family from `glide.buildname` + `glide.buildtag`.
 *
 * Release name comes from the build name (falling back to the build tag when
 * the build name is absent or unparseable; an unparseable build name is kept
 * verbatim as a last resort). The patch number always comes from the build
 * tag; a tag without a patch yields the bare release name.
 *
 * @returns e.g. "Australia Patch 5" | "Australia" | null when nothing is usable
 */
export function parseInstanceFamily(
	buildName?: string | null,
	buildTag?: string | null
): string | null {
	const name =
		releaseName(buildName) ??
		releaseName(buildTag) ??
		(typeof buildName === "string" ? buildName.trim() || null : null);
	if (!name) return null;
	const patch = patchNumber(buildTag);
	return patch ? `${name} Patch ${patch}` : name;
}
