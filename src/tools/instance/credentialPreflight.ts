/**
 * The shared peek-only credential preflight for the named-instance tools
 * (`get_instance_info`, `search_instance_apps`).
 *
 * One schema-v2 bulk metadata read answers whether a tool may contact an
 * instance. The four states the store can express — origin absent, rejection
 * tombstone, present-unverified generation, present-verified generation — stay
 * distinct here instead of collapsing into one "authenticated" boolean:
 * presence, historical verification, and browser-auth recovery are independent
 * concepts (ADR-0002, and the `Credential lifecycle` glossary entry).
 *
 * Nothing in this module opens a browser, polls, or contacts ServiceNow.
 */
import type { CredentialVerification, StoredInstanceSummary } from "@auth/instanceCredentials.js";

/**
 * - `missing_origin` — the store holds no entry at all: never authenticated.
 * - `rejected` — a tombstone: the instance refused these credentials, and the
 *   store removed them but kept the non-secret rejection evidence.
 * - `unverified` — a current generation with no observed outcome yet.
 * - `verified` — a current generation with accepted historical evidence.
 */
export type CredentialPreflightState = "missing_origin" | "rejected" | "unverified" | "verified";

export type CredentialPreflight =
	| { state: "missing_origin"; status: null }
	| { state: "rejected"; status: StoredInstanceSummary }
	| { state: "unverified"; status: StoredInstanceSummary }
	| { state: "verified"; status: StoredInstanceSummary };

/**
 * Classify one origin's bulk metadata report. Pure.
 *
 * The store never reports rejected evidence with credentials present, so a
 * present generation is either unverified or verified; the rejected branch is
 * reachable only through a tombstone.
 */
export function classifyCredentialStatus(
	report: StoredInstanceSummary | null
): CredentialPreflight {
	if (report === null) return { state: "missing_origin", status: null };
	if (report.lastVerification?.result === "rejected") {
		return { state: "rejected", status: report };
	}
	return report.lastVerification
		? { state: "verified", status: report }
		: { state: "unverified", status: report };
}

/** Only a usable stored credential lets a tool contact the instance. */
export function canContactInstance(preflight: CredentialPreflight): boolean {
	return preflight.state === "unverified" || preflight.state === "verified";
}

/**
 * The public, safe auth block: credential presence plus the latest historical
 * verification evidence. Never a secret, never a generation ID, and never an
 * inferred validity claim.
 */
export function publicCredentialStatus(preflight: CredentialPreflight): {
	credentialPresent: boolean;
	lastVerification: CredentialVerification | null;
} {
	return {
		credentialPresent: preflight.status?.credentialPresent ?? false,
		lastVerification: preflight.status?.lastVerification ?? null
	};
}

const AUTHENTICATE_NOW =
	`Authenticate first (reauthenticate_instance with this instanceUrl, or simply retry an ` +
	`action tool — it opens the browser login automatically), then retry.`;

const PEEK_ONLY_CLAUSE = `this tool is peek-only: no browser was opened and the instance was not contacted.`;

/**
 * Recovery guidance for the states that cannot contact the instance. Each
 * state gets its own wording, because "never authenticated" and "the instance
 * refused these credentials" need different next steps.
 */
export function credentialRecoveryHint(
	origin: string,
	preflight: CredentialPreflight
): string | null {
	if (preflight.state === "missing_origin") {
		return `No credentials are stored for ${origin} — ${PEEK_ONLY_CLAUSE} ` + AUTHENTICATE_NOW;
	}
	if (preflight.state === "rejected") {
		const rejected = preflight.status.lastVerification;
		return (
			`The instance rejected the stored credentials for ${origin} ` +
			`(observed ${rejected?.at}, HTTP ${rejected?.statusCode}) and the credential ` +
			`store has removed them — ${PEEK_ONLY_CLAUSE} ` +
			`list_instances shows the same rejection until new credentials arrive. ` +
			AUTHENTICATE_NOW
		);
	}
	return null;
}
