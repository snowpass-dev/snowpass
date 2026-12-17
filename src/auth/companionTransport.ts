/**
 * The one way the MCP reaches the companion over HTTP (contract v3
 * authentication protocol, see src/companion/protocol.ts).
 *
 * - Address: an explicit `port` option, else discovery (SNC_COMPANION_URL >
 *   SNC_COMPANION_PORT > endpoint.json > 47600).
 * - Authentication: the MCP token (SNC_COMPANION_TOKEN, else the companion
 *   home's mcp.token) never crosses the socket. Every request is HMAC-signed
 *   with a fresh nonce and timestamp, and every response must carry
 *   X-Snmcp-Proof computed with the same key over (nonce, status, body). A
 *   response without a valid proof is never parsed:
 *     401        → mcp.token is re-read once and the request re-signed; a second
 *                  401 is `unauthorized` (stale token, or another process holds
 *                  the port). Never spawns, never sends shutdown.
 *     503 starting → the companion is still loading its store: retried briefly.
 *     anything else → `companion_untrusted`: the port is held by a process that
 *                  is not this user's companion. Not retried, nothing spawned.
 * - Start: when nothing answers (connection refused) and autostart is on, the
 *   companion is spawned once (ensureCompanion) and the request re-sent. A
 *   POST is never re-sent after a reset (it may have been applied).
 *
 * Token values never appear in errors or logs.
 */
import { readFileSync } from "node:fs";
import { SNC_CONFIG } from "@config/index.js";
import { isValidToken } from "../companion/auth.js";
import { MCP_TOKEN_PREFIX } from "../companion/constants.js";
import { companionPaths } from "../companion/paths.js";
import {
	MCP_PRINCIPAL_ID,
	PROOF_HEADER,
	SealError,
	deriveAuthKey,
	deriveSealKey,
	signedAuthorization,
	unsealSecrets,
	verifyResponseProof,
	type SecretPair
} from "../companion/protocol.js";
import {
	autostartEnabled,
	discoverCompanion,
	ensureCompanion,
	resetSpawnState,
	type DiscoveredEndpoint,
	type EnsureResult
} from "../companion/spawn.js";

export interface CompanionRequestOptions {
	/** Talk to 127.0.0.1:<port> instead of the discovered endpoint (no auto-start). */
	port?: number;
	/** Abort each request after this many milliseconds (default 5000). */
	timeoutMs?: number;
}

export interface CompanionRequestInit {
	method?: "GET" | "POST" | "DELETE";
	/** JSON-serializable request body. */
	body?: unknown;
}

/** A response whose proof verified: safe to parse. */
export type VerifiedCompanionResponse = Response & {
	/** Open a `sealed` field of this response (sealed for this request's nonce). */
	unsealSecrets(sealed: unknown): SecretPair;
};

export const DEFAULT_COMPANION_TIMEOUT_MS = 5000;
const STARTING_RETRY_MS = 250;
const STARTING_DEADLINE_MS = 15_000;

let cachedFileToken: string | null | undefined;
let ensureInflight: Promise<EnsureResult> | null = null;

/** Forget cached token/ensure state (tests, or after the companion home changes). */
export function resetCompanionTransport(): void {
	cachedFileToken = undefined;
	ensureInflight = null;
	resetSpawnState();
}

/** The MCP token: SNC_COMPANION_TOKEN, else the mcp.token file (null when absent). */
export function readMcpToken(options: { reload?: boolean } = {}): string | null {
	const override = process.env.SNC_COMPANION_TOKEN?.trim();
	if (override) return override;
	if (!options.reload && cachedFileToken !== undefined) return cachedFileToken;
	try {
		cachedFileToken = readFileSync(companionPaths().mcpToken, "utf8").trim() || null;
	} catch {
		cachedFileToken = null;
	}
	return cachedFileToken;
}

function validPort(port: number | undefined): port is number {
	return port !== undefined && Number.isInteger(port) && port > 0 && port < 65536;
}

/** Where companion requests go right now. */
export function companionEndpoint(port?: number): DiscoveredEndpoint {
	if (validPort(port)) {
		return { baseUrl: `http://127.0.0.1:${port}`, port, source: "port", local: true };
	}
	return discoverCompanion({ configPort: SNC_CONFIG.auth.companionPort ?? null });
}

export function companionUrl(path: string, port?: number): string {
	return `${companionEndpoint(port).baseUrl}${path}`;
}

/** Start the companion if it is not answering (one shared attempt at a time). */
export function ensureCompanionRunning(
	options: { forceStart?: boolean } = {}
): Promise<EnsureResult> {
	if (!options.forceStart && !autostartEnabled()) {
		const endpoint = companionEndpoint();
		return Promise.resolve({
			state: "disabled",
			endpoint,
			reason: "SNC_COMPANION_AUTOSTART is false"
		});
	}
	ensureInflight ??= (async () => {
		// Loaded lazily: version.js reads package.json, which some suites mock away.
		const { SERVER_VERSION } = await import("../version.js");
		return ensureCompanion({
			version: SERVER_VERSION,
			configPort: SNC_CONFIG.auth.companionPort ?? null,
			forceStart: options.forceStart,
			requestShutdown: (request) => requestVerifiedShutdown(request)
		});
	})().finally(() => {
		ensureInflight = null;
	});
	return ensureInflight;
}

/** POST /companion/shutdown; true only when a proven 202 came back. Never throws. */
async function requestVerifiedShutdown(request: { restart: boolean }): Promise<boolean> {
	try {
		const response = await companionFetch(
			"/companion/shutdown",
			{ method: "POST", body: { restart: request.restart } },
			{ timeoutMs: 2000, noStart: true }
		);
		return response.status === 202;
	} catch {
		return false;
	}
}

function errorCodes(error: unknown): string[] {
	const codes: string[] = [];
	const seen = new Set<unknown>();
	let current: unknown = error;
	while (current && typeof current === "object" && !seen.has(current)) {
		seen.add(current);
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string") codes.push(code);
		const match = /\b(ECONNREFUSED|ECONNRESET)\b/.exec(
			String((current as { message?: unknown }).message ?? "")
		);
		if (match) codes.push(match[1]);
		current = (current as { cause?: unknown }).cause;
	}
	return codes;
}

/**
 * Whether nothing (or nothing finished) answered. ECONNREFUSED means the
 * request never reached a process; a reset may come after the companion
 * applied the request, so it only counts for requests safe to re-send.
 */
function isNotListening(error: unknown, idempotent: boolean): boolean {
	const codes = errorCodes(error);
	if (codes.includes("ECONNREFUSED")) return true;
	return idempotent && (codes.includes("ECONNRESET") || codes.includes("UND_ERR_SOCKET"));
}

/** A companion that could not be reached even after trying to start it. */
export class CompanionUnreachableError extends Error {
	readonly code = "companion_unreachable";
	constructor(
		readonly url: string,
		readonly reason: string,
		options?: { cause?: unknown }
	) {
		super(`The companion at ${url} is not reachable (${reason}).`, options);
		this.name = "CompanionUnreachableError";
	}
}

/**
 * The responder did not prove it holds the MCP key.
 *   companion_untrusted — a response without a valid proof: another process
 *                         holds the port. Never retried.
 *   unauthorized        — 401 twice (after re-reading mcp.token): the token is
 *                         stale, or another process holds the port.
 *   companion_starting  — the companion kept answering 503 starting.
 */
export class CompanionTrustError extends Error {
	constructor(
		readonly code: "companion_untrusted" | "unauthorized" | "companion_starting",
		message: string,
		readonly port: number
	) {
		super(message);
		this.name = "CompanionTrustError";
	}
}

function untrusted(endpoint: DiscoveredEndpoint, status: number): CompanionTrustError {
	return new CompanionTrustError(
		"companion_untrusted",
		`Port ${endpoint.port} is held by a process that is not your companion: its HTTP ${status} answer did not prove knowledge of the MCP token, so its answer was ignored (requests carry no token or secret). ` +
			`Stop that process (or run the companion with --port <n> and set SNC_COMPANION_PORT), then retry.`,
		endpoint.port
	);
}

function unauthorized(endpoint: DiscoveredEndpoint): CompanionTrustError {
	return new CompanionTrustError(
		"unauthorized",
		`The companion at ${endpoint.baseUrl} rejected servicenow-mcp's signed request. Either the MCP token is stale ` +
			`(servicenow-mcp and the companion must use the same companion home, SNC_COMPANION_HOME, and token, mcp.token or SNC_COMPANION_TOKEN; restarting the companion re-reads it), ` +
			`or port ${endpoint.port} is held by another process that is not your companion.`,
		endpoint.port
	);
}

interface RawExchange {
	status: number;
	statusText: string;
	headers: Headers;
	bytes: Buffer;
	nonce: string;
	authKey: Buffer;
	verified: boolean;
}

async function readBytes(response: Response): Promise<Buffer> {
	if (typeof response.arrayBuffer === "function") {
		return Buffer.from(await response.arrayBuffer());
	}
	return Buffer.alloc(0);
}

async function exchange(
	endpoint: DiscoveredEndpoint,
	path: string,
	init: CompanionRequestInit,
	token: string,
	timeoutMs: number
): Promise<RawExchange> {
	const url = new URL(path, endpoint.baseUrl);
	const method = init.method ?? "GET";
	const body = init.body !== undefined ? JSON.stringify(init.body) : "";
	const authKey = deriveAuthKey(token);
	// Sign the request-target exactly as fetch puts it on the request line.
	const { authorization, nonce } = signedAuthorization(authKey, MCP_PRINCIPAL_ID, {
		method,
		target: url.pathname + url.search,
		body
	});
	const headers: Record<string, string> = {
		Accept: "application/json",
		Authorization: authorization
	};
	if (init.body !== undefined) headers["Content-Type"] = "application/json";
	const response = await fetch(url.href, {
		method,
		headers,
		...(init.body !== undefined ? { body } : {}),
		redirect: "error",
		signal: AbortSignal.timeout(timeoutMs)
	});
	const bytes = await readBytes(response);
	const proof = response.headers?.get?.(PROOF_HEADER) ?? null;
	return {
		status: response.status,
		statusText: response.statusText ?? "",
		headers: response.headers,
		bytes,
		nonce,
		authKey,
		verified:
			proof !== null && verifyResponseProof(authKey, nonce, response.status, bytes, proof)
	};
}

function isStarting(raw: RawExchange): boolean {
	if (raw.status !== 503) return false;
	try {
		const body = JSON.parse(raw.bytes.toString("utf8")) as { error?: { code?: unknown } };
		return body?.error?.code === "starting";
	} catch {
		return false;
	}
}

function toVerifiedResponse(raw: RawExchange): VerifiedCompanionResponse {
	const response = new Response(raw.bytes.length > 0 ? new Uint8Array(raw.bytes) : null, {
		status: raw.status,
		statusText: raw.statusText,
		headers: { "content-type": raw.headers?.get?.("content-type") ?? "application/json" }
	});
	const sealKey = deriveSealKey(raw.authKey);
	return Object.assign(response, {
		unsealSecrets: (sealed: unknown) => unsealSecrets(sealKey, raw.nonce, sealed)
	});
}

export { SealError };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Send one authenticated request to the companion. Resolves only a response
 * whose proof verified; transport failures reject (CompanionUnreachableError
 * when a start was attempted), trust failures reject with CompanionTrustError.
 */
export async function companionFetch(
	path: string,
	init: CompanionRequestInit = {},
	options: CompanionRequestOptions & { noStart?: boolean } = {}
): Promise<VerifiedCompanionResponse> {
	const endpoint = companionEndpoint(options.port);
	const timeoutMs = options.timeoutMs ?? DEFAULT_COMPANION_TIMEOUT_MS;
	const idempotent = (init.method ?? "GET") !== "POST";
	const mayStart = !validPort(options.port) && !options.noStart;
	const override = !!process.env.SNC_COMPANION_TOKEN?.trim();

	const tokenOrThrow = (token: string | null): string => {
		if (token && isValidToken(token, MCP_TOKEN_PREFIX)) return token;
		if (token && override) {
			throw new CompanionTrustError(
				"unauthorized",
				`SNC_COMPANION_TOKEN must start with "${MCP_TOKEN_PREFIX}" followed by at least 32 characters.`,
				endpoint.port
			);
		}
		throw new CompanionUnreachableError(
			endpoint.baseUrl,
			token
				? `${companionPaths().mcpToken} does not contain a valid MCP token`
				: `no MCP token yet (${companionPaths().mcpToken}); the companion has not been started for this home`
		);
	};

	let token = readMcpToken();
	if (!token && mayStart) {
		const ensured = await ensureCompanionRunning();
		if (ensured.state === "running") token = readMcpToken({ reload: true });
	}
	token = tokenOrThrow(token);

	const send = async (current: string): Promise<RawExchange> => {
		try {
			return await exchange(endpoint, path, init, current, timeoutMs);
		} catch (error) {
			if (!mayStart || !isNotListening(error, idempotent)) throw error;
			const ensured = await ensureCompanionRunning();
			if (ensured.state !== "running") {
				if (ensured.state === "disabled") throw error;
				throw new CompanionUnreachableError(endpoint.baseUrl, ensured.reason, {
					cause: error
				});
			}
			token = tokenOrThrow(readMcpToken({ reload: true }));
			return exchange(endpoint, path, init, token, timeoutMs);
		}
	};

	let raw = await send(token);
	const deadline = Date.now() + STARTING_DEADLINE_MS;
	while (!raw.verified && isStarting(raw)) {
		if (Date.now() >= deadline) {
			throw new CompanionTrustError(
				"companion_starting",
				`The companion at ${endpoint.baseUrl} is still starting; retry in a moment.`,
				endpoint.port
			);
		}
		await sleep(STARTING_RETRY_MS);
		raw = await exchange(endpoint, path, init, token, timeoutMs);
	}

	if (!raw.verified && raw.status === 401) {
		const reloaded = override ? null : readMcpToken({ reload: true });
		if (reloaded && reloaded !== token && isValidToken(reloaded, MCP_TOKEN_PREFIX)) {
			token = reloaded;
			raw = await exchange(endpoint, path, init, token, timeoutMs);
		}
		if (!raw.verified && raw.status === 401) throw unauthorized(endpoint);
	}
	if (!raw.verified) throw untrusted(endpoint, raw.status);
	return toVerifiedResponse(raw);
}
