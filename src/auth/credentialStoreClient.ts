/**
 * Schema-v3 client for the companion's local credential server.
 *
 * This module is the MCP transport boundary for the companion-owned credential
 * store. It deliberately keeps the two response shapes separate:
 *
 * - bulk status is safe metadata only and never contains secrets or generation
 *   IDs;
 * - a per-instance secret read contains the origin, generation ID, and
 *   verification evidence needed to execute one named-instance action.
 *
 * Every request is HMAC-signed and every response proof-checked by
 * companionTransport before this module parses it; secrets arrive `sealed`
 * (AES-256-GCM bound to the request nonce) and are opened here.
 *
 * Entries are keyed by instance origin. The companion owns generation identity,
 * credential comparison, tombstones, and evidence transitions. The MCP only
 * validates the wire contract and reports the result of a request it actually
 * made.
 */
import { getErrorMessage } from "@utils/error.js";
import {
	CompanionTrustError,
	CompanionUnreachableError,
	companionFetch,
	companionUrl,
	type CompanionRequestInit,
	type VerifiedCompanionResponse
} from "./companionTransport.js";

export const CREDENTIAL_STORE_SCHEMA_VERSION = 3;

export interface CredentialVerification {
	result: "accepted" | "rejected";
	observedAt: string;
	statusCode: number;
}

/** Safe metadata returned by the bulk status operation. */
export interface StoredInstanceSummary {
	instanceUrl: string;
	credentialPresent: boolean;
	lastVerification: CredentialVerification | null;
	/**
	 * When the companion last captured this entry, including an identical
	 * re-capture that kept the generation. Null when the entry was stored before
	 * the field existed.
	 */
	lastCapturedAt: string | null;
	/** The ServiceNow user the extension saw when it captured, when known. */
	userName: string | null;
}

/**
 * Secret/generation model returned only by the named-instance read operation.
 * This type is internal to the action path and must never be copied into a
 * public list response.
 */
export interface SecretCredentialEntry {
	schemaVersion: typeof CREDENTIAL_STORE_SCHEMA_VERSION;
	instanceUrl: string;
	generationId: string;
	token: string | null;
	cookie: string | null;
	lastVerification: CredentialVerification | null;
}

export type SecretEntryState = "missing" | "present" | "tombstone";

export interface SecretReadResult {
	instanceUrl: string;
	state: SecretEntryState;
	entry: SecretCredentialEntry | null;
}

export interface CredentialStoreOptions {
	/**
	 * Talk to 127.0.0.1:<port> instead of the discovered companion endpoint
	 * (SNC_COMPANION_URL > SNC_COMPANION_PORT > endpoint.json > 47600).
	 */
	port?: number;
	/** Abort the credential-server read after this many milliseconds. */
	timeoutMs?: number;
}

export interface CredentialVerificationUpdate {
	schemaVersion: typeof CREDENTIAL_STORE_SCHEMA_VERSION;
	instanceUrl: string;
	generationId: string;
	lastVerification: CredentialVerification;
}

export type VerificationResult =
	{ kind: "recorded"; update: CredentialVerificationUpdate } | { kind: "stale_generation" };

/** A stable class for callers that need to distinguish transport availability. */
export class CredentialStoreUnavailableError extends Error {
	readonly code = "credential_store_unavailable";

	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "CredentialStoreUnavailableError";
	}
}

/** A stable class for a companion/store contract that cannot be consumed. */
export class CredentialStoreUnsupportedError extends Error {
	readonly code = "credential_store_unsupported";

	constructor(message: string) {
		super(message);
		this.name = "CredentialStoreUnsupportedError";
	}
}

/** A malformed or non-success response from the local credential server. */
export class CredentialStoreResponseError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "CredentialStoreResponseError";
		this.code = code;
	}
}

/** A missing origin is a normal, distinguishable read outcome, not a store error. */
export class CredentialStoreMissingError extends Error {
	readonly code = "not_found";

	constructor(instanceUrl: string) {
		super(`No stored credentials for instanceUrl="${instanceUrl}".`);
		this.name = "CredentialStoreMissingError";
	}
}

const UPGRADE_GUIDANCE =
	"Upgrade the companion and servicenow-mcp so both use the schema-v3 credential-store contract.";
const BULK_RESPONSE_FIELDS = ["success", "schemaVersion", "serverTime", "instances"] as const;
const BULK_INSTANCE_FIELDS = ["instanceUrl", "credentialPresent", "lastVerification"] as const;
/**
 * Always sent by a contract-v3 companion (each may be null). Their absence is
 * read as null rather than as a malformed item, so a store entry written
 * before a field existed, or a minimal test double, still parses; any other
 * unknown field is still rejected.
 */
const BULK_OPTIONAL_ITEM_FIELDS = ["lastCapturedAt", "userName"] as const;
const BULK_STATUS_PATH = "/mcp/credentials/instances";
const VERIFICATION_FIELDS = ["result", "observedAt", "statusCode"] as const;
const SECRET_RESPONSE_FIELDS = [
	"success",
	"schemaVersion",
	"instanceUrl",
	"generationId",
	"sealed",
	"lastVerification"
] as const;
const VERIFICATION_RESPONSE_FIELDS = [
	"success",
	"schemaVersion",
	"instanceUrl",
	"generationId",
	"lastVerification"
] as const;
export function normalizeOrigin(instanceUrl: string): string {
	try {
		return new URL(instanceUrl).origin;
	} catch {
		throw new Error(`Invalid instanceUrl: "${instanceUrl}"`);
	}
}

const START_HINT =
	'Ensure the companion is running ("servicenow-mcp companion start", or let servicenow-mcp start it), then retry.';

/**
 * One companion request. Transport failures become
 * CredentialStoreUnavailableError; a responder that cannot prove it is the
 * companion becomes CredentialStoreResponseError `companion_untrusted` or
 * `unauthorized` (never retried, never answered by a browser flow).
 */
async function sendToStore(
	path: string,
	init: CompanionRequestInit,
	options: CredentialStoreOptions,
	operation: string
): Promise<VerifiedCompanionResponse> {
	try {
		return await companionFetch(path, init, options);
	} catch (error) {
		if (error instanceof CompanionTrustError) {
			if (error.code === "companion_starting") {
				throw new CredentialStoreUnavailableError(error.message, { cause: error });
			}
			throw new CredentialStoreResponseError(error.code, error.message);
		}
		const url =
			error instanceof CompanionUnreachableError
				? error.url
				: companionUrl(path, options.port);
		const details =
			error instanceof CompanionUnreachableError ? error.reason : getErrorMessage(error);
		throw new CredentialStoreUnavailableError(
			`Unable to ${operation} the companion credential store at ${url}. ${START_HINT} Details: ${details}`,
			{ cause: error }
		);
	}
}

function assertObject(value: unknown, context: string): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: ${context} must be an object. ${UPGRADE_GUIDANCE}`
		);
	}
	return value as Record<string, unknown>;
}

function assertExactFields(
	value: Record<string, unknown>,
	allowed: readonly string[],
	context: string,
	optional: readonly string[] = []
): void {
	const unexpected = Object.keys(value).find(
		(key) => !allowed.includes(key) && !optional.includes(key)
	);
	if (unexpected) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: unexpected field "${unexpected}" in ${context}. ${UPGRADE_GUIDANCE}`
		);
	}
	const missing = allowed.find((key) => !(key in value));
	if (missing) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: missing field "${missing}" in ${context}. ${UPGRADE_GUIDANCE}`
		);
	}
}

function isCanonicalIsoTimestamp(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function parseVerification(value: unknown, context: string): CredentialVerification | null {
	if (value === null) return null;
	const verification = assertObject(value, context);
	assertExactFields(verification, VERIFICATION_FIELDS, context);

	if (verification.result !== "accepted" && verification.result !== "rejected") {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: ${context}.result is invalid. ${UPGRADE_GUIDANCE}`
		);
	}
	if (!isCanonicalIsoTimestamp(verification.observedAt)) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: ${context}.observedAt must be a canonical ISO 8601 timestamp. ${UPGRADE_GUIDANCE}`
		);
	}
	if (!Number.isInteger(verification.statusCode)) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: ${context}.statusCode must be an integer. ${UPGRADE_GUIDANCE}`
		);
	}

	const statusCode = verification.statusCode as number;
	const validStatus =
		verification.result === "accepted"
			? statusCode >= 200 && statusCode < 300
			: statusCode === 401;
	if (!validStatus) {
		throw new CredentialStoreResponseError(
			"malformed_response",
			`Malformed schema-v3 credential-store response: ${context} status is inconsistent with its result. ${UPGRADE_GUIDANCE}`
		);
	}

	return {
		result: verification.result,
		observedAt: verification.observedAt,
		statusCode
	};
}

/**
 * A server that answers the origin-keyed routes, but not the schema-v3
 * contract they belong to. Reported as unsupported rather than as an empty or
 * missing store so the caller is told to upgrade instead of being sent into a
 * browser flow that cannot succeed.
 */
function unsupportedRoute(detail: string): CredentialStoreUnsupportedError {
	return new CredentialStoreUnsupportedError(
		`Unsupported companion credential-store contract: ${detail}. ${UPGRADE_GUIDANCE}`
	);
}

/**
 * Whether a 404 is the frozen "no entry for this origin" answer.
 *
 * The contract only defines a 404 for `not_found`, and every non-2xx credential
 * response must use the structured `{ success: false, error: { code, message } }`
 * envelope. A server without the origin-keyed routes answers 404 from its
 * default handler instead, with no envelope at all — that is a missing route, not
 * a missing origin, and it must never be read as "never authenticated".
 */
function isStructuredNotFound(body: unknown): boolean {
	return structuredCode(body) === "not_found";
}

function unsupportedResponse(schemaVersion: unknown): CredentialStoreUnsupportedError {
	const printable =
		(typeof schemaVersion === "number" && Number.isFinite(schemaVersion)) ||
		(typeof schemaVersion === "string" &&
			schemaVersion.length <= 32 &&
			/^\d+(?:\.\d+)*$/.test(schemaVersion))
			? String(schemaVersion)
			: "of an invalid type";
	const detail =
		schemaVersion === undefined
			? "schema version is missing"
			: `schema version ${printable} is unsupported`;
	return new CredentialStoreUnsupportedError(
		`Unsupported companion credential-store contract: ${detail}. ${UPGRADE_GUIDANCE}`
	);
}

function structuredCode(value: unknown): string | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const error = (value as Record<string, unknown>).error;
	if (!error || typeof error !== "object" || Array.isArray(error)) return undefined;
	const code = (error as Record<string, unknown>).code;
	return typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(code) ? code : undefined;
}

function structuredStoreVersion(value: unknown): unknown {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const error = (value as Record<string, unknown>).error;
	if (!error || typeof error !== "object" || Array.isArray(error)) return undefined;
	return (error as Record<string, unknown>).storeSchemaVersion;
}

async function readJson(response: Response): Promise<unknown> {
	if (typeof response.json !== "function") return undefined;
	try {
		return await response.json();
	} catch {
		return undefined;
	}
}

async function requestStore<T>(
	path: string,
	options: CredentialStoreOptions,
	parse: (value: unknown) => T,
	operation: string
): Promise<T> {
	const url = companionUrl(path, options.port);
	const response = await sendToStore(path, {}, options, operation);

	const body = await readJson(response);
	if (!response.ok) {
		const code = structuredCode(body);
		const storeSchemaVersion = structuredStoreVersion(body);
		if (response.status === 503 || code === "unsupported_schema") {
			throw unsupportedResponse(storeSchemaVersion);
		}
		// A server without the bulk route answers 404. For status, that is an
		// unsupported contract, not an empty store.
		if (response.status === 404 && operation === "read") {
			throw unsupportedResponse(storeSchemaVersion);
		}
		throw new CredentialStoreResponseError(
			code ?? "store_request_failed",
			`Companion credential store at ${url} returned ${response.status} ${response.statusText}${code ? ` (${code})` : ""}. Ensure the companion is healthy and retry.`
		);
	}
	return parse(body);
}

function malformed(detail: string): CredentialStoreResponseError {
	return new CredentialStoreResponseError(
		"malformed_response",
		`Malformed schema-v3 credential-store response: ${detail}. ${UPGRADE_GUIDANCE}`
	);
}

/**
 * The checks every bulk item gets: an origin URL, a boolean presence flag, and
 * evidence consistent with that presence.
 */
function parseBulkItemStatus(
	item: Record<string, unknown>,
	context: string
): StoredInstanceSummary {
	if (
		typeof item.instanceUrl !== "string" ||
		normalizeOrigin(item.instanceUrl) !== item.instanceUrl
	) {
		throw malformed(`${context} instanceUrl must be an origin URL`);
	}
	if (typeof item.credentialPresent !== "boolean") {
		throw malformed(`${context} credentialPresent must be a boolean`);
	}

	const lastVerification = parseVerification(
		item.lastVerification,
		`${context} lastVerification`
	);
	if (!item.credentialPresent && lastVerification?.result === "accepted") {
		throw malformed(`${context} cannot have accepted evidence without credentials`);
	}
	if (item.credentialPresent && lastVerification?.result === "rejected") {
		throw malformed(`${context} cannot have rejected evidence with credentials present`);
	}

	const lastCapturedAt = item.lastCapturedAt ?? null;
	if (lastCapturedAt !== null && !isCanonicalIsoTimestamp(lastCapturedAt)) {
		throw malformed(`${context} lastCapturedAt must be null or a canonical ISO 8601 timestamp`);
	}
	const userName = item.userName ?? null;
	if (userName !== null && typeof userName !== "string") {
		throw malformed(`${context} userName must be a string or null`);
	}

	return {
		instanceUrl: item.instanceUrl,
		credentialPresent: item.credentialPresent,
		lastVerification,
		lastCapturedAt,
		userName
	};
}

function parseBulkInstances(value: unknown): StoredInstanceSummary[] {
	if (!Array.isArray(value)) {
		throw malformed("instances must be an array");
	}

	const origins = new Set<string>();
	return value.map((raw, index) => {
		const context = `instance item ${index}`;
		const item = assertObject(raw, context);
		assertExactFields(item, BULK_INSTANCE_FIELDS, context, BULK_OPTIONAL_ITEM_FIELDS);
		const status = parseBulkItemStatus(item, context);
		if (origins.has(status.instanceUrl)) {
			throw malformed(`duplicate instanceUrl at ${context}`);
		}
		origins.add(status.instanceUrl);
		return status;
	});
}

/** Read all safe instance metadata in exactly one bulk request. */
export async function listStoredInstances(
	options: CredentialStoreOptions = {}
): Promise<StoredInstanceSummary[]> {
	return requestStore(
		BULK_STATUS_PATH,
		options,
		(value) => {
			const body = assertObject(value, "bulk response");
			if (body.schemaVersion !== CREDENTIAL_STORE_SCHEMA_VERSION) {
				throw unsupportedResponse(body.schemaVersion);
			}
			assertExactFields(body, BULK_RESPONSE_FIELDS, "bulk response");
			if (body.success !== true) {
				throw malformed("success must be true");
			}
			if (!isCanonicalIsoTimestamp(body.serverTime)) {
				throw malformed("serverTime must be a canonical ISO 8601 value");
			}
			return parseBulkInstances(body.instances);
		},
		"read"
	);
}

interface SecretMaterial {
	generationId: string;
	token: string | null;
	cookie: string | null;
	lastVerification: CredentialVerification | null;
}

type Unseal = VerifiedCompanionResponse["unsealSecrets"];

/** Generation, secrets (unsealed), and evidence from a secret read. */
function parseSecretMaterial(
	body: Record<string, unknown>,
	context: string,
	unseal: Unseal
): SecretMaterial {
	if (typeof body.generationId !== "string" || body.generationId.length === 0) {
		throw malformed(`${context} generationId is required`);
	}
	let secrets: { token: string | null; cookie: string | null };
	try {
		secrets = unseal(body.sealed);
	} catch {
		throw malformed(`${context} sealed secrets could not be opened`);
	}

	const { token, cookie } = secrets;
	const lastVerification = parseVerification(
		body.lastVerification,
		`${context} lastVerification`
	);
	if (
		(token === null || token === "") &&
		(cookie === null || cookie === "") &&
		lastVerification?.result !== "rejected"
	) {
		throw malformed("a present entry must contain token or cookie");
	}
	if (lastVerification?.result === "rejected" && (token || cookie)) {
		throw malformed("rejected evidence cannot include secret material");
	}

	return { generationId: body.generationId, token, cookie, lastVerification };
}

function parseSecretEntry(
	value: unknown,
	instanceUrl: string,
	unseal: Unseal
): SecretCredentialEntry {
	const body = assertObject(value, "secret response");
	if (body.schemaVersion !== CREDENTIAL_STORE_SCHEMA_VERSION) {
		throw unsupportedResponse(body.schemaVersion);
	}
	assertExactFields(body, SECRET_RESPONSE_FIELDS, "secret response");
	if (body.success !== true) {
		throw malformed("secret response success must be true");
	}
	if (
		typeof body.instanceUrl !== "string" ||
		normalizeOrigin(body.instanceUrl) !== body.instanceUrl
	) {
		throw malformed("secret response instanceUrl must be an origin URL");
	}
	if (body.instanceUrl !== instanceUrl) {
		throw new CredentialStoreResponseError(
			"credential_isolation_violation",
			`Credential isolation violation: requested "${instanceUrl}" but the local server returned "${body.instanceUrl}".`
		);
	}

	return {
		schemaVersion: CREDENTIAL_STORE_SCHEMA_VERSION,
		instanceUrl: body.instanceUrl,
		...parseSecretMaterial(body, "secret response", unseal)
	};
}

type SecretFetch = { kind: "missing" } | { kind: "found"; body: unknown; unseal: Unseal };

/**
 * GET one secret route. A structured `not_found` is a missing entry; a 404
 * without the envelope means the route itself is absent (an incompatible server).
 */
async function fetchSecret(
	path: string,
	options: CredentialStoreOptions,
	route: string
): Promise<SecretFetch> {
	const url = companionUrl(path, options.port);
	const response = await sendToStore(path, {}, options, "read");

	if (response.status === 404) {
		if (isStructuredNotFound(await readJson(response))) {
			return { kind: "missing" };
		}
		throw unsupportedRoute(
			`${route} did not answer with the schema-v3 "not_found" error (HTTP 404)`
		);
	}
	if (!response.ok) {
		const body = await readJson(response);
		const code = structuredCode(body);
		const storeSchemaVersion = structuredStoreVersion(body);
		if (response.status === 503 || code === "unsupported_schema") {
			throw unsupportedResponse(storeSchemaVersion);
		}
		throw new CredentialStoreResponseError(
			code ?? "secret_read_failed",
			`Companion credential store at ${url} returned ${response.status} ${response.statusText}${code ? ` (${code})` : ""}. Ensure the companion is healthy and retry.`
		);
	}
	return {
		kind: "found",
		body: await readJson(response),
		unseal: (sealed) => response.unsealSecrets(sealed)
	};
}

function secretState(entry: { token: string | null; cookie: string | null }): SecretEntryState {
	return entry.token || entry.cookie ? "present" : "tombstone";
}

/** Read one origin's secret/generation entry, preserving missing vs tombstone. */
export async function readInstanceSecret(
	instanceUrl: string,
	options: CredentialStoreOptions = {}
): Promise<SecretReadResult> {
	const normalized = normalizeOrigin(instanceUrl);
	const path = `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(normalized)}`;

	const read = await fetchSecret(path, options, "the origin-keyed credential read route");
	if (read.kind === "missing") {
		return { instanceUrl: normalized, state: "missing", entry: null };
	}
	const entry = parseSecretEntry(read.body, normalized, read.unseal);
	return { instanceUrl: normalized, state: secretState(entry), entry };
}

function parseVerificationResponse(
	value: unknown,
	instanceUrl: string,
	generationId: string,
	statusCode: number
): CredentialVerificationUpdate {
	const body = assertObject(value, "verification response");
	if (body.schemaVersion !== CREDENTIAL_STORE_SCHEMA_VERSION) {
		throw unsupportedResponse(body.schemaVersion);
	}
	assertExactFields(body, VERIFICATION_RESPONSE_FIELDS, "verification response");
	if (body.success !== true) {
		throw malformed("verification response success must be true");
	}
	if (body.instanceUrl !== instanceUrl || body.generationId !== generationId) {
		throw new CredentialStoreResponseError(
			"credential_isolation_violation",
			`Credential verification response did not identify the requested origin and generation.`
		);
	}

	return {
		schemaVersion: CREDENTIAL_STORE_SCHEMA_VERSION,
		instanceUrl,
		generationId,
		lastVerification: parseReportedEvidence(body, "verification response", statusCode)
	};
}

/** The evidence the server recorded must be for the status that was reported. */
function parseReportedEvidence(
	body: Record<string, unknown>,
	context: string,
	statusCode: number
): CredentialVerification {
	const lastVerification = parseVerification(
		body.lastVerification,
		`${context} lastVerification`
	);
	if (!lastVerification || lastVerification.statusCode !== statusCode) {
		throw malformed("verification evidence did not match the reported status");
	}
	return lastVerification;
}

function invalidVerificationStatus(statusCode: number): CredentialStoreResponseError | null {
	if (
		!Number.isInteger(statusCode) ||
		(statusCode !== 401 && (statusCode < 200 || statusCode >= 300))
	) {
		return new CredentialStoreResponseError(
			"verification_status_invalid",
			`Credential verification statusCode must be a 2xx status or 401.`
		);
	}
	return null;
}

type VerificationPost = { kind: "stale_generation" } | { kind: "recorded"; body: unknown };

/**
 * POST one verification route. A 409 is the explicit stale-generation no-op;
 * a structured `not_found` means the entry is gone; a 404 without the envelope
 * means the route itself is absent.
 */
async function postVerification(
	path: string,
	payload: Record<string, unknown>,
	options: CredentialStoreOptions,
	missing: () => Error
): Promise<VerificationPost> {
	const url = companionUrl(path, options.port);
	const response = await sendToStore(
		path,
		{ method: "POST", body: payload },
		options,
		"report credential verification to"
	);

	const body = await readJson(response);
	if (!response.ok) {
		const code = structuredCode(body);
		if (code === "stale_generation" || response.status === 409) {
			return { kind: "stale_generation" };
		}
		if (code === "not_found") {
			throw missing();
		}
		if (response.status === 404) {
			// No frozen error envelope, so the verification route itself is absent.
			throw unsupportedRoute(
				`the credential verification route did not answer with the schema-v3 "not_found" error (HTTP 404)`
			);
		}
		if (response.status === 503 || code === "unsupported_schema") {
			throw unsupportedResponse(structuredStoreVersion(body));
		}
		throw new CredentialStoreResponseError(
			code ?? "verification_write_failed",
			`Companion credential store at ${url} returned ${response.status} ${response.statusText}${code ? ` (${code})` : ""}.`
		);
	}
	return { kind: "recorded", body };
}

/**
 * Report a response for the exact named-instance generation. The local server
 * applies the accepted/rejected transition and stamps its own observation time.
 *
 * This function throws for a real write failure. Callers reporting a successful
 * ServiceNow action may intentionally catch that failure because accepted
 * evidence is best effort; callers invalidating a rejected generation must
 * propagate it so they never claim that stale secrets were removed.
 */
export async function recordCredentialVerification(
	instanceUrl: string,
	generationId: string,
	statusCode: number,
	options: CredentialStoreOptions = {}
): Promise<VerificationResult> {
	const invalid = invalidVerificationStatus(statusCode);
	if (invalid) return Promise.reject(invalid);

	const normalized = normalizeOrigin(instanceUrl);

	const posted = await postVerification(
		"/mcp/credentials/instance/verification",
		{ instanceUrl: normalized, generationId, statusCode },
		options,
		() => new CredentialStoreMissingError(normalized)
	);
	if (posted.kind === "stale_generation") return posted;
	return {
		kind: "recorded",
		update: parseVerificationResponse(posted.body, normalized, generationId, statusCode)
	};
}

const DELETE_RESPONSE_FIELDS = ["success", "instanceUrl", "deleted"] as const;

/**
 * Explicitly forget one origin (`companion forget`, or the extension's Remove).
 * Resolves whether an entry existed. This is not the rejection contract: a 401
 * is recorded as a tombstone through recordCredentialVerification.
 */
export async function deleteStoredInstance(
	instanceUrl: string,
	options: CredentialStoreOptions = {}
): Promise<boolean> {
	const normalized = normalizeOrigin(instanceUrl);
	const path = `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(normalized)}`;
	const url = companionUrl(path, options.port);
	const response = await sendToStore(path, { method: "DELETE" }, options, "delete from");
	const body = await readJson(response);
	if (!response.ok) {
		const code = structuredCode(body);
		throw new CredentialStoreResponseError(
			code ?? "delete_failed",
			`Companion credential store at ${url} returned ${response.status}${code ? ` (${code})` : ""}.`
		);
	}
	const parsed = assertObject(body, "delete response");
	assertExactFields(parsed, DELETE_RESPONSE_FIELDS, "delete response");
	if (
		parsed.success !== true ||
		parsed.instanceUrl !== normalized ||
		typeof parsed.deleted !== "boolean"
	) {
		throw malformed("delete response must echo the origin and report deleted as a boolean");
	}
	return parsed.deleted;
}
