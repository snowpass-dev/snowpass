/**
 * MCP client for the companion's management routes (contract v3): health,
 * status, pairing, unpair, shutdown, key rotation, reset and capture intents.
 * The credential routes live in credentialStoreClient.ts.
 *
 * Every request is HMAC-signed and every response proof-checked by
 * companionTransport; responses are then checked against the field lists in
 * contracts/credential-store-v3.json. Failures are CompanionApiError with the
 * companion's stable error code (or companion_untrusted / unauthorized /
 * companion_starting from the transport).
 */
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { CONTRACT_VERSION, SERVICE_NAME } from "../companion/constants.js";
import { probeHealth, type HealthInfo } from "../companion/spawn.js";
import {
	CompanionTrustError,
	CompanionUnreachableError,
	companionEndpoint,
	companionFetch,
	type CompanionRequestInit,
	type CompanionRequestOptions
} from "./companionTransport.js";

export class CompanionApiError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status: number | null = null
	) {
		super(message);
		this.name = "CompanionApiError";
	}
}

export interface CompanionPairingSummary {
	id: string;
	label: string | null;
	extensionOrigin: string;
	pairedAt: string;
	lastSeenAt: string | null;
}

export interface CompanionStatus {
	serverTime: string;
	keySource: string;
	storeRecovered: boolean;
	instanceCount: number;
	pairings: CompanionPairingSummary[];
}

export interface PairingStart {
	code: string;
	expiresAt: string;
}

export type PairingState = "pending" | "paired" | "expired";

const DEFAULT_TIMEOUT_MS = 5000;

async function call(
	path: string,
	init: CompanionRequestInit,
	options: CompanionRequestOptions = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
	let response: Response;
	try {
		response = await companionFetch(path, init, { timeoutMs: DEFAULT_TIMEOUT_MS, ...options });
	} catch (error) {
		if (error instanceof CompanionTrustError) {
			throw new CompanionApiError(error.code, error.message);
		}
		const reason =
			error instanceof CompanionUnreachableError ? error.reason : getErrorMessage(error);
		throw new CompanionApiError(
			"companion_unreachable",
			`The companion at ${companionEndpoint(options.port).baseUrl} is not reachable: ${reason}. ` +
				`Start it with "servicenow-mcp companion start".`
		);
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		body = undefined;
	}
	const record =
		body && typeof body === "object" && !Array.isArray(body)
			? (body as Record<string, unknown>)
			: {};
	if (!response.ok) {
		const error = record.error as { code?: unknown; message?: unknown } | undefined;
		const code = typeof error?.code === "string" ? error.code : "http_error";
		const message =
			typeof error?.message === "string" ? error.message : `HTTP ${response.status}`;
		throw new CompanionApiError(
			code,
			`Companion request ${path.split("?")[0]} failed: ${message} (${code})`,
			response.status
		);
	}
	return { status: response.status, body: record };
}

function expectFields(body: Record<string, unknown>, fields: string[], what: string): void {
	const missing = fields.find((field) => !(field in body));
	if (missing || body.success !== true) {
		throw new CompanionApiError(
			"malformed_response",
			`Companion returned a malformed ${what} response`
		);
	}
}

export async function getCompanionHealth(
	options: CompanionRequestOptions = {}
): Promise<HealthInfo | null> {
	const health = await probeHealth(
		companionEndpoint(options.port).baseUrl,
		options.timeoutMs ?? 1500
	);
	if (!health || health.service !== SERVICE_NAME) return null;
	return health;
}

export function isCompatibleHealth(health: HealthInfo | null): boolean {
	return (
		!!health && health.service === SERVICE_NAME && health.contractVersion === CONTRACT_VERSION
	);
}

export async function getCompanionStatus(
	options: CompanionRequestOptions = {}
): Promise<CompanionStatus> {
	const { body } = await call("/companion/status", {}, options);
	expectFields(
		body,
		["serverTime", "keySource", "storeRecovered", "instanceCount", "pairings"],
		"status"
	);
	return {
		serverTime: body.serverTime as string,
		keySource: body.keySource as string,
		storeRecovered: body.storeRecovered as boolean,
		instanceCount: body.instanceCount as number,
		pairings: (body.pairings as CompanionPairingSummary[]) ?? []
	};
}

export async function startPairing(
	label?: string | null,
	options: CompanionRequestOptions = {}
): Promise<PairingStart> {
	const { body } = await call(
		"/companion/pairing/start",
		{ method: "POST", body: label ? { label } : {} },
		options
	);
	expectFields(body, ["code", "expiresAt"], "pairing start");
	return { code: body.code as string, expiresAt: body.expiresAt as string };
}

export async function getPairingState(
	code: string,
	options: CompanionRequestOptions = {}
): Promise<PairingState> {
	const { body } = await call(
		`/companion/pairing/status?code=${encodeURIComponent(code)}`,
		{},
		options
	);
	expectFields(body, ["state"], "pairing status");
	const state = body.state;
	if (state !== "pending" && state !== "paired" && state !== "expired") {
		throw new CompanionApiError(
			"malformed_response",
			"Companion returned an unknown pairing state"
		);
	}
	return state;
}

export async function unpairExtensions(
	target: { id: string } | { all: true },
	options: CompanionRequestOptions = {}
): Promise<number> {
	const query = "all" in target ? "?all=1" : `?id=${encodeURIComponent(target.id)}`;
	const { body } = await call(`/companion/pairing${query}`, { method: "DELETE" }, options);
	expectFields(body, ["removed"], "unpair");
	return Number(body.removed) || 0;
}

export async function shutdownCompanion(options: CompanionRequestOptions = {}): Promise<void> {
	await call("/companion/shutdown", { method: "POST", body: {} }, options);
}

export async function rotateCompanionKey(
	options: CompanionRequestOptions & { to?: "keychain" | "file" } = {}
): Promise<{ keyId: string; keySource: string }> {
	const { to, ...requestOptions } = options;
	const { body } = await call(
		"/companion/rotate-key",
		{ method: "POST", body: to ? { to } : {} },
		requestOptions
	);
	expectFields(body, ["keyId", "keySource"], "rotate-key");
	return { keyId: body.keyId as string, keySource: body.keySource as string };
}

export async function resetCompanion(
	options: CompanionRequestOptions = {}
): Promise<{ removedPairings: number }> {
	const { body } = await call(
		"/companion/reset",
		{ method: "POST", body: { confirm: true } },
		options
	);
	expectFields(body, ["removedPairings"], "reset");
	return { removedPairings: Number(body.removedPairings) || 0 };
}

/**
 * Tell the companion that this MCP is about to open a login page for
 * `instanceUrl`, so the extension may capture that origin without a click
 * (an intent lives 10 minutes; a successful capture consumes it). Never
 * throws: without an intent the extension asks the user to confirm instead.
 */
export async function registerCaptureIntent(
	instanceUrl: string,
	options: CompanionRequestOptions = {}
): Promise<void> {
	try {
		const origin = new URL(instanceUrl).origin;
		const { body } = await call(
			"/companion/capture-intents",
			{ method: "POST", body: { instanceUrl: origin } },
			options
		);
		expectFields(body, ["instanceUrl", "expiresAt"], "capture intent");
	} catch (error) {
		logger.warn("Could not register a capture intent with the companion", {
			error: getErrorMessage(error)
		});
	}
}
