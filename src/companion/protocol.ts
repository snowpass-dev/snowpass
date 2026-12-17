/**
 * Companion authentication protocol (contract v3): pure node:crypto primitives
 * shared by the companion and the MCP client. extension/lib/companion.js
 * implements the same functions with WebCrypto; both are checked against
 * __fixtures__/protocol-vectors.json.
 *
 * No secret ever crosses the socket:
 *   authKey  = HMAC-SHA256(key = UTF-8(token), "snmcp-auth-v1")
 *   sealKey  = HMAC-SHA256(authKey, "snmcp-seal-v1")
 *   request  Authorization: SNMCP-HMAC id=<mcp|pairingId>, ts=<ms>, nonce=<b64url16>, sig=<b64url>
 *            sig = HMAC(authKey, "SNMCP-v1\n" METHOD "\n" target "\n" ts "\n" nonce "\n" hex(sha256(body)))
 *            target = the raw request-target (path + "?" + query) exactly as sent
 *   response X-Snmcp-Proof: HMAC(authKey, "SNMCP-v1-resp\n" nonce "\n" status "\n" hex(sha256(body)))
 *   sealed   b64url(iv(12) || ciphertext || tag(16)), AES-256-GCM(sealKey),
 *            AAD = "snmcp-seal-v1\n" + request nonce, plaintext JSON {token, cookie}
 *
 * Pairing bootstrap (no token exists yet; the 12-character code is the secret):
 *   codeProof   = HMAC(UTF-8(code12), "snmcp-pair-v1\n" + clientNonce)
 *   sealedToken = AES-256-GCM(HMAC(UTF-8(code12), "snmcp-pair-seal-v1\n" + clientNonce), AAD = pairingId)
 *   proof       = HMAC(HMAC(UTF-8(code12), "snmcp-pair-v1-resp"), clientNonce "\n" status "\n" hex(sha256(body)))
 */
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual
} from "node:crypto";

export const AUTH_SCHEME = "SNMCP-HMAC";
/** Response proof header (lower case, as node:http exposes it). */
export const PROOF_HEADER = "x-snmcp-proof";
/** Requests whose ts is further than this from the server clock are refused. */
export const AUTH_WINDOW_MS = 120_000;
export const NONCE_BYTES = 16;
/** The principal id the MCP signs with; extensions sign with their pairingId. */
export const MCP_PRINCIPAL_ID = "mcp";

const IV_BYTES = 12;
const TAG_BYTES = 16;

export type Bytes = Buffer | Uint8Array | string;

const toBuffer = (value: Bytes): Buffer =>
	typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);

export const b64url = (value: Uint8Array): string => Buffer.from(value).toString("base64url");

/** Strict base64url decode (no padding, no other characters); null when invalid. */
export function fromB64url(value: unknown): Buffer | null {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) return null;
	const decoded = Buffer.from(value, "base64url");
	return decoded.toString("base64url") === value ? decoded : null;
}

const hmac = (key: Bytes, message: Bytes): Buffer =>
	createHmac("sha256", toBuffer(key)).update(toBuffer(message)).digest();

export const sha256Hex = (data: Bytes): string =>
	createHash("sha256").update(toBuffer(data)).digest("hex");

export function deriveAuthKey(token: string): Buffer {
	return hmac(token, "snmcp-auth-v1");
}

export function deriveSealKey(authKey: Uint8Array): Buffer {
	return hmac(authKey, "snmcp-seal-v1");
}

export function newNonce(): string {
	return b64url(randomBytes(NONCE_BYTES));
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && timingSafeEqual(a, b);
}

export interface RequestToSign {
	method: string;
	/** Raw request-target: path + "?" + query exactly as sent on the request line. */
	target: string;
	ts: number;
	nonce: string;
	body: Bytes;
}

export function requestStringToSign(request: RequestToSign): string {
	return [
		"SNMCP-v1",
		request.method.toUpperCase(),
		request.target,
		String(request.ts),
		request.nonce,
		sha256Hex(request.body)
	].join("\n");
}

export function signRequest(authKey: Uint8Array, request: RequestToSign): string {
	return b64url(hmac(authKey, requestStringToSign(request)));
}

export interface AuthorizationParts {
	id: string;
	ts: number;
	nonce: string;
	sig: string;
}

export function formatAuthorization(parts: AuthorizationParts): string {
	return `${AUTH_SCHEME} id=${parts.id}, ts=${parts.ts}, nonce=${parts.nonce}, sig=${parts.sig}`;
}

const AUTHORIZATION =
	/^SNMCP-HMAC id=([A-Za-z0-9_-]{1,64}), ts=(\d{1,16}), nonce=([A-Za-z0-9_-]{22}), sig=([A-Za-z0-9_-]{43})$/;

/** Parse an Authorization header; null unless it is exactly the SNMCP-HMAC form. */
export function parseAuthorization(header: unknown): AuthorizationParts | null {
	if (typeof header !== "string") return null;
	const match = AUTHORIZATION.exec(header.trim());
	if (!match) return null;
	const ts = Number(match[2]);
	if (!Number.isSafeInteger(ts)) return null;
	if (fromB64url(match[3]) === null || fromB64url(match[4]) === null) return null;
	return { id: match[1], ts, nonce: match[3], sig: match[4] };
}

export function verifyRequestSignature(
	authKey: Uint8Array,
	request: RequestToSign,
	sig: string
): boolean {
	const presented = fromB64url(sig);
	if (!presented) return false;
	return constantTimeEqual(hmac(authKey, requestStringToSign(request)), presented);
}

/** Build the Authorization header for one request (fresh nonce and ts unless injected). */
export function signedAuthorization(
	authKey: Uint8Array,
	id: string,
	request: { method: string; target: string; body: Bytes },
	inject: { ts?: number; nonce?: string } = {}
): { authorization: string; nonce: string; ts: number } {
	const ts = inject.ts ?? Date.now();
	const nonce = inject.nonce ?? newNonce();
	const sig = signRequest(authKey, { ...request, ts, nonce });
	return { authorization: formatAuthorization({ id, ts, nonce, sig }), nonce, ts };
}

export function responseProof(
	authKey: Uint8Array,
	nonce: string,
	status: number,
	body: Bytes
): string {
	return b64url(hmac(authKey, `SNMCP-v1-resp\n${nonce}\n${status}\n${sha256Hex(body)}`));
}

export function verifyResponseProof(
	authKey: Uint8Array,
	nonce: string,
	status: number,
	body: Bytes,
	proof: unknown
): boolean {
	const presented = fromB64url(proof);
	if (!presented) return false;
	const expected = Buffer.from(responseProof(authKey, nonce, status, body), "base64url");
	return constantTimeEqual(expected, presented);
}

/** AES-256-GCM seal: b64url(iv || ciphertext || tag). */
export function seal(key: Uint8Array, aad: string, plaintext: string, iv?: Uint8Array): string {
	const nonce = iv ? Buffer.from(iv) : randomBytes(IV_BYTES);
	if (nonce.length !== IV_BYTES) throw new Error("seal: the IV must be 12 bytes");
	const cipher = createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(Buffer.from(aad, "utf8"));
	const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	return b64url(Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]));
}

export class SealError extends Error {
	constructor() {
		super("Sealed value could not be opened");
		this.name = "SealError";
	}
}

/** Open a sealed value; throws SealError on any malformation or tag mismatch. */
export function unseal(key: Uint8Array, aad: string, sealed: unknown): string {
	const raw = fromB64url(sealed);
	if (!raw || raw.length < IV_BYTES + TAG_BYTES) throw new SealError();
	try {
		const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
		decipher.setAAD(Buffer.from(aad, "utf8"));
		decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
		return Buffer.concat([
			decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)),
			decipher.final()
		]).toString("utf8");
	} catch {
		throw new SealError();
	}
}

export const secretAad = (nonce: string): string => `snmcp-seal-v1\n${nonce}`;

export interface SecretPair {
	token: string | null;
	cookie: string | null;
}

export function sealSecrets(
	sealKey: Uint8Array,
	nonce: string,
	secrets: SecretPair,
	iv?: Uint8Array
): string {
	return seal(
		sealKey,
		secretAad(nonce),
		JSON.stringify({ token: secrets.token, cookie: secrets.cookie }),
		iv
	);
}

/** Open a sealed {token, cookie}; throws SealError unless it is exactly that shape. */
export function unsealSecrets(sealKey: Uint8Array, nonce: string, sealed: unknown): SecretPair {
	let parsed: unknown;
	try {
		parsed = JSON.parse(unseal(sealKey, secretAad(nonce), sealed));
	} catch {
		throw new SealError();
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SealError();
	const record = parsed as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	if (keys.length !== 2 || keys[0] !== "cookie" || keys[1] !== "token") throw new SealError();
	for (const field of ["token", "cookie"] as const) {
		if (record[field] !== null && typeof record[field] !== "string") throw new SealError();
	}
	return { token: record.token as string | null, cookie: record.cookie as string | null };
}

// ── Pairing bootstrap ──────────────────────────────────────────────────────

export function pairingCodeProof(code12: string, clientNonce: string): string {
	return b64url(hmac(code12, `snmcp-pair-v1\n${clientNonce}`));
}

export function verifyPairingCodeProof(
	code12: string,
	clientNonce: string,
	proof: unknown
): boolean {
	const presented = fromB64url(proof);
	if (!presented) return false;
	return constantTimeEqual(hmac(code12, `snmcp-pair-v1\n${clientNonce}`), presented);
}

export function pairingSealKey(code12: string, clientNonce: string): Buffer {
	return hmac(code12, `snmcp-pair-seal-v1\n${clientNonce}`);
}

export function sealPairingToken(
	code12: string,
	clientNonce: string,
	pairingId: string,
	token: string,
	iv?: Uint8Array
): string {
	return seal(pairingSealKey(code12, clientNonce), pairingId, token, iv);
}

export function pairingResponseProof(
	code12: string,
	clientNonce: string,
	status: number,
	body: Bytes
): string {
	const key = hmac(code12, "snmcp-pair-v1-resp");
	return b64url(hmac(key, `${clientNonce}\n${status}\n${sha256Hex(body)}`));
}
