/**
 * Client for the local servicenow-mcp companion (contract v3).
 *
 * Every request goes to http://127.0.0.1:<port> only, is aborted after
 * COMPANION_TIMEOUT_MS, and has its response checked field by field before
 * anything is trusted. Errors are CompanionError with a stable `code`.
 * Tokens and cookies are never logged or put in error messages.
 *
 * Authentication protocol (WebCrypto; the companion implements the same in
 * src/companion/protocol.ts, and both are checked against
 * src/companion/__fixtures__/protocol-vectors.json):
 *   - The pairing token never crosses the socket. authKey = HMAC-SHA256(token,
 *     "snmcp-auth-v1"); each request carries
 *     `Authorization: SNMCP-HMAC id=<pairingId>, ts=<ms>, nonce=<b64url>, sig=<b64url>`.
 *   - Every response must carry X-Snmcp-Proof = HMAC(authKey, nonce, status,
 *     body digest). It is checked BEFORE the body is parsed; a response
 *     without a valid proof comes from a process that is not the companion
 *     (`companion_untrusted`), except a 401 (`unauthorized`: the pairing was
 *     rejected, or another program holds the port).
 *   - The captured token and cookie travel only `sealed` (AES-256-GCM under
 *     HMAC(authKey, "snmcp-seal-v1"), bound to the request nonce).
 *   - Pairing sends a proof of the 12-character code, never the code; the
 *     companion answers with the token sealed under a key derived from the
 *     code and proves its answer with the code.
 */

import {
	COMPANION_HOST,
	COMPANION_TIMEOUT_MS,
	CONTRACT_VERSION,
	EXT_TOKEN_PREFIX,
	SCHEMA_VERSION,
	SERVICE_NAME
} from "./constants.js";
import { instanceOrigin } from "./pageClassifier.js";
import { isValidPort } from "./storage.js";

export class CompanionError extends Error {
	constructor(code, message, { status = null } = {}) {
		super(message);
		this.name = "CompanionError";
		this.code = code;
		this.status = status;
	}
}

// ── Protocol primitives (WebCrypto) ─────────────────────────────────────────

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const utf8 = (value) => (typeof value === "string" ? encoder.encode(value) : value);

export function b64urlEncode(bytes) {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict base64url decode; null when the input is not canonical base64url. */
export function b64urlDecode(text) {
	if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1)
		return null;
	const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
	let binary;
	try {
		binary = atob(padded);
	} catch (_) {
		return null;
	}
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	return b64urlEncode(bytes) === text ? bytes : null;
}

async function hmac(keyBytes, message) {
	const key = await subtle().importKey(
		"raw",
		utf8(keyBytes),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"]
	);
	return new Uint8Array(await subtle().sign("HMAC", key, utf8(message)));
}

export async function sha256Hex(data) {
	const digest = new Uint8Array(await subtle().digest("SHA-256", utf8(data)));
	return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function equalBytes(a, b) {
	if (!a || !b || a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

export function deriveAuthKey(token) {
	return hmac(token, "snmcp-auth-v1");
}

export function deriveSealKey(authKey) {
	return hmac(authKey, "snmcp-seal-v1");
}

export function randomNonce() {
	return b64urlEncode(globalThis.crypto.getRandomValues(new Uint8Array(16)));
}

export async function requestStringToSign({ method, target, ts, nonce, body }) {
	return `SNMCP-v1\n${method.toUpperCase()}\n${target}\n${ts}\n${nonce}\n${await sha256Hex(body)}`;
}

export async function signRequest(authKey, request) {
	return b64urlEncode(await hmac(authKey, await requestStringToSign(request)));
}

export async function responseProof(authKey, nonce, status, body) {
	return b64urlEncode(
		await hmac(authKey, `SNMCP-v1-resp\n${nonce}\n${status}\n${await sha256Hex(body)}`)
	);
}

async function proofMatches(expected, presented) {
	return equalBytes(b64urlDecode(expected), b64urlDecode(presented));
}

/** AES-256-GCM seal: base64url(iv(12) || ciphertext || tag(16)). */
export async function seal(keyBytes, aad, plaintext, iv) {
	const nonce = iv ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
	const key = await subtle().importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
	const sealed = new Uint8Array(
		await subtle().encrypt(
			{ name: "AES-GCM", iv: nonce, additionalData: utf8(aad), tagLength: 128 },
			key,
			utf8(plaintext)
		)
	);
	const out = new Uint8Array(nonce.length + sealed.length);
	out.set(nonce, 0);
	out.set(sealed, nonce.length);
	return b64urlEncode(out);
}

/** Open a sealed value; throws CompanionError("bad_response") on any failure. */
export async function unseal(keyBytes, aad, sealed) {
	const raw = b64urlDecode(sealed);
	if (!raw || raw.length < 28) throw unsupported("sealed value");
	try {
		const key = await subtle().importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
			"decrypt"
		]);
		const plain = await subtle().decrypt(
			{ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(aad), tagLength: 128 },
			key,
			raw.slice(12)
		);
		return decoder.decode(plain);
	} catch (_) {
		throw unsupported("sealed value");
	}
}

export const secretAad = (nonce) => `snmcp-seal-v1\n${nonce}`;

export function pairingCodeProof(code12, clientNonce) {
	return hmac(code12, `snmcp-pair-v1\n${clientNonce}`).then(b64urlEncode);
}

export function pairingSealKey(code12, clientNonce) {
	return hmac(code12, `snmcp-pair-seal-v1\n${clientNonce}`);
}

export async function pairingResponseProof(code12, clientNonce, status, body) {
	const key = await hmac(code12, "snmcp-pair-v1-resp");
	return b64urlEncode(await hmac(key, `${clientNonce}\n${status}\n${await sha256Hex(body)}`));
}

// ── Pair codes ──────────────────────────────────────────────────────────────

// Crockford base32 without I, L, O, U.
const CODE_GROUP = "[0-9A-HJKMNP-TV-Z]{4}";
// The port separator is required: code characters include digits.
const PAIR_CODE = new RegExp(`^(\\d{1,5})-(${CODE_GROUP})-?(${CODE_GROUP})-?(${CODE_GROUP})$`);

/**
 * Parse a pair code as printed by `companion pair` (`47600-K7QF-M2XD-9WTA`).
 * Case, spaces and the Crockford look-alikes I/L→1 and O→0 are forgiven.
 * Returns { port, code } where code is the 12 normalized characters (no port,
 * no dashes) the pairing proof is computed from, or null.
 */
export function parsePairingCode(input) {
	if (typeof input !== "string" || input.length > 64) return null;
	const compact = input
		.trim()
		.toUpperCase()
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-");
	const match = PAIR_CODE.exec(compact.replace(/[IL]/g, "1").replace(/O/g, "0"));
	if (!match) return null;
	const port = Number(match[1]);
	if (!isValidPort(port)) return null;
	return { port, code: `${match[2]}${match[3]}${match[4]}` };
}

// ── Response validation ─────────────────────────────────────────────────────

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;
const isIsoOrNull = (v) => v === null || (typeof v === "string" && !Number.isNaN(Date.parse(v)));
const isIso = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));

function hasExactKeys(body, keys) {
	const actual = Object.keys(body).sort();
	const expected = [...keys].sort();
	return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}

function unsupported(what) {
	return new CompanionError("bad_response", `Companion returned an unsupported ${what} response`);
}

export function validateHealth(body) {
	if (
		!isObject(body) ||
		body.service !== SERVICE_NAME ||
		!isNonEmptyString(body.version) ||
		!Number.isInteger(body.contractVersion)
	) {
		throw unsupported("health");
	}
	if (body.contractVersion !== CONTRACT_VERSION) {
		throw new CompanionError(
			"contract_mismatch",
			`Companion speaks contract ${body.contractVersion}; this extension needs ${CONTRACT_VERSION}`
		);
	}
	return {
		version: body.version,
		contractVersion: body.contractVersion,
		managedBy: body.managedBy ?? null
	};
}

/** The pairing response, before its sealed token is opened. */
export function validatePairingComplete(body) {
	if (
		!isObject(body) ||
		!hasExactKeys(body, ["success", "pairingId", "sealedToken", "contractVersion"]) ||
		body.success !== true ||
		!isNonEmptyString(body.pairingId) ||
		!/^[A-Za-z0-9_-]{1,64}$/.test(body.pairingId) ||
		!isNonEmptyString(body.sealedToken)
	) {
		throw unsupported("pairing");
	}
	if (body.contractVersion !== CONTRACT_VERSION) {
		throw new CompanionError("contract_mismatch", "Companion contract version does not match");
	}
	return { pairingId: body.pairingId, sealedToken: body.sealedToken };
}

export function validateWriteResponse(body, expectedOrigin) {
	if (
		!isObject(body) ||
		!hasExactKeys(body, ["success", "schemaVersion", "instanceUrl", "generationId"]) ||
		body.success !== true ||
		body.schemaVersion !== SCHEMA_VERSION ||
		body.instanceUrl !== expectedOrigin ||
		!isNonEmptyString(body.generationId)
	) {
		throw unsupported("credential write");
	}
	return { instanceUrl: body.instanceUrl, generationId: body.generationId };
}

function validateVerification(v) {
	return (
		v === null ||
		(isObject(v) &&
			(v.result === "accepted" || v.result === "rejected") &&
			isIsoOrNull(v.observedAt) &&
			(v.statusCode === undefined || v.statusCode === null || Number.isInteger(v.statusCode)))
	);
}

const SECRET_FIELDS = ["token", "cookie", "generationId", "sealed"];

export function validateInstanceList(body) {
	if (
		!isObject(body) ||
		body.success !== true ||
		body.schemaVersion !== SCHEMA_VERSION ||
		!Array.isArray(body.instances)
	) {
		throw unsupported("instance list");
	}
	// A secret in a list response is a protocol violation: reject it all. Any
	// other entry this extension cannot read is skipped, so one odd instance
	// does not hide the rest.
	if (body.instances.some((entry) => isObject(entry) && SECRET_FIELDS.some((f) => f in entry))) {
		throw unsupported("instance list");
	}
	const readable = body.instances.filter(
		(entry) =>
			isObject(entry) &&
			isNonEmptyString(entry.instanceUrl) &&
			typeof entry.credentialPresent === "boolean" &&
			validateVerification(entry.lastVerification ?? null) &&
			isIsoOrNull(entry.lastCapturedAt ?? null) &&
			(entry.userName == null || typeof entry.userName === "string")
	);
	return readable.map((entry) => {
		return {
			instanceUrl: entry.instanceUrl,
			credentialPresent: entry.credentialPresent,
			lastVerification: entry.lastVerification ?? null,
			lastCapturedAt: entry.lastCapturedAt ?? null,
			userName: entry.userName ?? null
		};
	});
}

export function validateDeleteResponse(body, expectedOrigin) {
	if (
		!isObject(body) ||
		body.success !== true ||
		body.instanceUrl !== expectedOrigin ||
		typeof body.deleted !== "boolean"
	) {
		throw unsupported("delete");
	}
	return { deleted: body.deleted };
}

export function validateUnpairResponse(body) {
	if (!isObject(body) || body.success !== true || !Number.isInteger(body.removed)) {
		throw unsupported("unpair");
	}
	return { removed: body.removed };
}

export function validateCaptureIntents(body) {
	if (
		!isObject(body) ||
		!hasExactKeys(body, ["success", "intents"]) ||
		body.success !== true ||
		!Array.isArray(body.intents)
	) {
		throw unsupported("capture intents");
	}
	// Each intent stands alone: one this extension cannot capture (for example
	// an http://127.0.0.1 instance) or cannot read is dropped, and the rest
	// still count. Dropping fails closed for that origin only.
	return body.intents
		.filter(
			(intent) =>
				isObject(intent) &&
				isNonEmptyString(intent.instanceUrl) &&
				instanceOrigin(intent.instanceUrl) === intent.instanceUrl &&
				isIso(intent.expiresAt)
		)
		.map((intent) => ({ instanceUrl: intent.instanceUrl, expiresAt: intent.expiresAt }));
}

export function validateStatus(body) {
	if (
		!isObject(body) ||
		body.success !== true ||
		!isIso(body.serverTime) ||
		typeof body.keySource !== "string" ||
		typeof body.storeRecovered !== "boolean" ||
		!Number.isInteger(body.instanceCount) ||
		!Array.isArray(body.pairings) ||
		body.pairings.some(
			(p) =>
				!isObject(p) ||
				"authKey" in p ||
				!isNonEmptyString(p.id) ||
				typeof p.extensionOrigin !== "string"
		)
	) {
		throw unsupported("status");
	}
	return {
		serverTime: body.serverTime,
		keySource: body.keySource,
		storeRecovered: body.storeRecovered,
		instanceCount: body.instanceCount,
		pairings: body.pairings.map((p) => ({
			id: p.id,
			label: p.label ?? null,
			extensionOrigin: p.extensionOrigin,
			pairedAt: p.pairedAt ?? null,
			lastSeenAt: p.lastSeenAt ?? null
		}))
	};
}

/** The `{success:false,error:{code,message}}` envelope as a CompanionError. */
function errorFromEnvelope(status, body) {
	const code =
		isObject(body) && isObject(body.error) && typeof body.error.code === "string"
			? body.error.code
			: "http_error";
	return new CompanionError(code, `Companion request failed with HTTP ${status} (${code})`, {
		status
	});
}

function untrusted(port, status) {
	return new CompanionError(
		"companion_untrusted",
		`Port ${port} is held by a program that is not your companion`,
		{ status }
	);
}

function parseJson(text) {
	if (text === "") return null;
	try {
		return JSON.parse(text);
	} catch (_) {
		return null;
	}
}

/**
 * Create a client. `getPairing` resolves the stored { port, token, pairingId }
 * (or null). `fetchImpl`, `timeoutMs`, `now` and `nonce` are injectable for tests.
 */
export function createCompanionClient({
	getPairing,
	fetchImpl = (...args) => globalThis.fetch(...args),
	timeoutMs = COMPANION_TIMEOUT_MS,
	now = () => Date.now(),
	nonce = randomNonce
} = {}) {
	/** One HTTP exchange; resolves { status, ok, text, headers }. */
	async function send(port, path, { method = "GET", headers = {}, body }) {
		if (!isValidPort(port)) throw new CompanionError("bad_port", "Invalid companion port");
		const signal = AbortSignal.timeout(timeoutMs);
		let response;
		try {
			response = await fetchImpl(`http://${COMPANION_HOST}:${port}${path}`, {
				method,
				headers: { Accept: "application/json", ...headers },
				body: body === "" || body === undefined ? undefined : body,
				credentials: "omit",
				cache: "no-store",
				redirect: "error",
				signal
			});
		} catch (_) {
			if (signal.aborted) {
				throw new CompanionError(
					"timeout",
					`Companion did not answer within ${timeoutMs}ms`
				);
			}
			throw new CompanionError("unreachable", `Companion is not reachable on port ${port}`);
		}
		let text = "";
		try {
			text =
				typeof response.text === "function"
					? await response.text()
					: JSON.stringify(await response.json());
		} catch (_) {
			text = "";
		}
		const proof =
			response.headers && typeof response.headers.get === "function"
				? response.headers.get("x-snmcp-proof")
				: null;
		return { status: response.status, ok: response.ok, text, proof };
	}

	/**
	 * A signed request for the paired extension. `buildBody(nonce, sealKey)`
	 * may produce the body after the nonce is known (sealed secrets).
	 */
	async function authed(path, { method = "GET", body, buildBody } = {}) {
		const pairing = await getPairing();
		if (!pairing)
			throw new CompanionError("not_paired", "The extension is not paired with a companion");
		const authKey = await deriveAuthKey(pairing.token);
		const requestNonce = nonce();
		const ts = now();
		const value = buildBody ? await buildBody(requestNonce, authKey) : body;
		const text = value === undefined ? "" : JSON.stringify(value);
		const url = new URL(`http://${COMPANION_HOST}:${pairing.port}${path}`);
		const sig = await signRequest(authKey, {
			method,
			target: url.pathname + url.search,
			ts,
			nonce: requestNonce,
			body: text
		});
		const headers = {
			Authorization: `SNMCP-HMAC id=${pairing.pairingId}, ts=${ts}, nonce=${requestNonce}, sig=${sig}`
		};
		if (text !== "") headers["Content-Type"] = "application/json";
		const response = await send(pairing.port, url.pathname + url.search, {
			method,
			headers,
			body: text
		});
		const verified =
			response.proof !== null &&
			(await proofMatches(
				await responseProof(authKey, requestNonce, response.status, response.text),
				response.proof
			));
		if (!verified) {
			if (response.status === 401) {
				throw new CompanionError(
					"unauthorized",
					`Pairing rejected — re-pair (or another program is using port ${pairing.port})`,
					{ status: 401 }
				);
			}
			const parsed = parseJson(response.text);
			if (response.status === 503 && parsed?.error?.code === "starting") {
				throw new CompanionError("starting", "The companion is still starting", {
					status: 503
				});
			}
			throw untrusted(pairing.port, response.status);
		}
		const parsed = parseJson(response.text);
		if (!response.ok) throw errorFromEnvelope(response.status, parsed);
		return parsed;
	}

	return {
		/** GET /health on `port` (defaults to the paired port). Unauthenticated: a hint only. */
		async health(port) {
			let target = port;
			if (target === undefined) target = (await getPairing())?.port;
			if (target === undefined)
				throw new CompanionError("not_paired", "No companion port known");
			const response = await send(target, "/health", {});
			const parsed = parseJson(response.text);
			if (!response.ok) throw errorFromEnvelope(response.status, parsed);
			return validateHealth(parsed);
		},

		/**
		 * POST /companion/pairing/complete with a parsed code ({ port, code }).
		 * The code never leaves the extension: only a proof of it does. Resolves
		 * { port, token, pairingId } for storage.
		 */
		async completePairing({ port, code }) {
			const clientNonce = nonce();
			const body = JSON.stringify({
				clientNonce,
				codeProof: await pairingCodeProof(code, clientNonce)
			});
			const response = await send(port, "/companion/pairing/complete", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body
			});
			const parsed = parseJson(response.text);
			if (!response.ok) throw errorFromEnvelope(response.status, parsed);
			const expected = await pairingResponseProof(
				code,
				clientNonce,
				response.status,
				response.text
			);
			if (response.proof === null || !(await proofMatches(expected, response.proof))) {
				throw untrusted(port, response.status);
			}
			const { pairingId, sealedToken } = validatePairingComplete(parsed);
			const token = await unseal(
				await pairingSealKey(code, clientNonce),
				pairingId,
				sealedToken
			);
			if (
				!token.startsWith(EXT_TOKEN_PREFIX) ||
				token.length < EXT_TOKEN_PREFIX.length + 32
			) {
				throw unsupported("pairing");
			}
			return { port, token, pairingId };
		},

		async getStatus() {
			return validateStatus(await authed("/companion/status"));
		},

		async listInstances() {
			return validateInstanceList(await authed("/mcp/credentials/instances"));
		},

		/** Origins the MCP asked to capture (active capture intents). */
		async getCaptureIntents() {
			return validateCaptureIntents(await authed("/companion/capture-intents"));
		},

		/** POST /mcp/credentials/instance with the secrets sealed. `cookie` may be null. */
		async writeCredential({ instanceUrl, token, cookie, userName }) {
			const origin = instanceOrigin(instanceUrl);
			if (!origin || origin !== instanceUrl) {
				throw new CompanionError("bad_instance", "instanceUrl must be an https origin");
			}
			if (!isNonEmptyString(token))
				throw new CompanionError("bad_token", "A session token is required");
			const secrets = JSON.stringify({
				token,
				cookie: isNonEmptyString(cookie) ? cookie : null
			});
			return validateWriteResponse(
				await authed("/mcp/credentials/instance", {
					method: "POST",
					buildBody: async (requestNonce, authKey) => {
						const body = {
							instanceUrl: origin,
							sealed: await seal(
								await deriveSealKey(authKey),
								secretAad(requestNonce),
								secrets
							)
						};
						if (isNonEmptyString(userName)) body.userName = userName;
						return body;
					}
				}),
				origin
			);
		},

		async deleteInstance(instanceUrl) {
			const query = `?instanceUrl=${encodeURIComponent(instanceUrl)}`;
			return validateDeleteResponse(
				await authed(`/mcp/credentials/instance${query}`, { method: "DELETE" }),
				instanceUrl
			);
		},

		/** DELETE /companion/pairing for this extension's own pairing. */
		async unpair() {
			return validateUnpairResponse(await authed("/companion/pairing", { method: "DELETE" }));
		}
	};
}
