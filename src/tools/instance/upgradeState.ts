/**
 * Pure helpers for deriving an instance's upgrade state from its
 * `sys_properties` — no I/O, verified end-to-end by `upgradeState.test.ts`.
 *
 * ServiceNow records an upgrade in two steps: the incoming WAR is written to
 * `glide.war.assigned`, then `glide.war` is rewritten to match once the
 * activation completes. Comparing the two therefore distinguishes a settled
 * instance from one mid-upgrade:
 *
 *   equal    → activation finished, nothing in flight
 *   differ   → an upgrade is in flight, or one was rolled back
 *
 * The two are genuinely indistinguishable from these properties alone, so the
 * mismatch note says so rather than picking one.
 */

/**
 * Upgrade state derived from the `glide.war` / `glide.war.assigned` pair.
 *
 * - `in-sync`  — both present and equal; the last upgrade completed.
 * - `mismatch` — both present and different; upgrade in flight or rolled back.
 * - `partial`  — exactly one present; nothing can be concluded.
 * - `unknown`  — neither present, so the state could not be read at all.
 */
export type UpgradeState = "in-sync" | "mismatch" | "partial" | "unknown";

/**
 * A WAR property counts as present only when it is a non-blank string.
 * `sys_properties` rows can legitimately store `""` (several do on a stock
 * dev instance), and an empty filename is not a WAR — treating it as a value
 * would report two blanks as `in-sync`, i.e. a clean instance on the strength
 * of data that was never there.
 */
function present(value: string | null | undefined): value is string {
	return typeof value === "string" && value.trim() !== "";
}

/**
 * Compare the two WAR properties into an {@link UpgradeState}.
 *
 * Both values are compared verbatim; ServiceNow stores both with the same
 * `.zip` suffix, so a suffix difference would be a real difference.
 */
export function parseUpgradeState(war?: string | null, warAssigned?: string | null): UpgradeState {
	const hasWar = present(war);
	const hasAssigned = present(warAssigned);
	if (hasWar && hasAssigned) {
		return war === warAssigned ? "in-sync" : "mismatch";
	}
	if (hasWar !== hasAssigned) return "partial";
	return "unknown";
}

/** Human-readable explanation for an {@link UpgradeState}. */
export function upgradeStateNote(state: UpgradeState): string {
	switch (state) {
		case "in-sync":
			return "glide.war and glide.war.assigned match — no upgrade is in flight.";
		case "mismatch":
			return (
				"glide.war and glide.war.assigned differ — an upgrade is in flight or was " +
				"rolled back. These two properties cannot distinguish the two; check the " +
				"instance upgrade history."
			);
		case "partial":
			return (
				"Only one of glide.war / glide.war.assigned is present — the upgrade state " +
				"cannot be determined."
			);
		case "unknown":
			return (
				"Neither glide.war nor glide.war.assigned was returned — the upgrade state " +
				"could not be read."
			);
	}
}
