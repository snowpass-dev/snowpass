/**
 * Shared credential-store shapes and errors.
 *
 * The open-source server keeps captured secrets in memory only and persists
 * safe metadata (presence, capture time, verification evidence) on disk via
 * localCredentialStore.ts. These types describe both halves and the stable
 * error codes tools rely on.
 */
import crypto from "crypto";

/** Historical verification evidence for one credential entry (no secrets). */
export interface CredentialVerification {
	result: "accepted" | "rejected";
	statusCode: number;
	/** ISO-8601 time the evidence was recorded. */
	at: string;
}

/** Safe, listable metadata for one stored instance (never contains a secret). */
export interface StoredInstanceSummary {
	instanceUrl: string;
	/** Whether a usable secret is currently held (in memory) for this origin. */
	credentialPresent: boolean;
	/** ISO-8601 time of the most recent capture, or null before any capture. */
	lastCapturedAt: string | null;
	/** Latest verification evidence, or null when none was ever recorded. */
	lastVerification: CredentialVerification | null;
}

/** A captured secret for one origin. Lives in memory only, never on disk. */
export interface SecretCredentialEntry {
	instanceUrl: string;
	/** ServiceNow session token (`g_ck`), sent as X-UserToken. */
	token: string;
	/** Session cookie header value for the origin. */
	cookie: string;
	/** Opaque ID minted per capture; 401 recovery compares these, never secrets. */
	generationId: string;
	/** ISO-8601 capture time. */
	capturedAt: string;
}

/** What a read of one origin found. */
export type SecretEntryState = "missing" | "present" | "tombstone";

/** Mint a new opaque credential generation ID. */
export function newGenerationId(): string {
	return crypto.randomUUID();
}

/** Normalize a URL to its `https://host[:port]` origin. Throws on garbage. */
export function normalizeOrigin(instanceUrl: string): string {
	const url = new URL(instanceUrl);
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`Unsupported protocol for instance URL: ${instanceUrl}`);
	}
	return url.origin;
}

/**
 * A structured credential-store failure with a stable machine-readable code
 * (repeated in the message, because tool handlers surface failures as plain
 * `Error: ${message}` strings).
 */
export class CredentialStoreResponseError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
		this.name = "CredentialStoreResponseError";
	}
}

/** The entry recovery wanted to mark rejected no longer exists. */
export class CredentialStoreMissingError extends Error {
	readonly code = "credential_entry_missing";

	constructor(message: string) {
		super(message);
		this.name = "CredentialStoreMissingError";
	}
}
