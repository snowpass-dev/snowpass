/**
 * The node:crypto protocol primitives reproduce every shared test vector
 * (__fixtures__/protocol-vectors.json, also checked by the extension suite).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	b64url,
	deriveAuthKey,
	deriveSealKey,
	parseAuthorization,
	pairingCodeProof,
	pairingResponseProof,
	pairingSealKey,
	requestStringToSign,
	responseProof,
	seal,
	sealPairingToken,
	sha256Hex,
	signRequest,
	signedAuthorization,
	unseal,
	unsealSecrets,
	verifyPairingCodeProof,
	verifyRequestSignature,
	verifyResponseProof
} from "./protocol.js";
import { normalizePairingCode } from "./pairing.js";

const vectors = JSON.parse(
	readFileSync(new URL("./__fixtures__/protocol-vectors.json", import.meta.url), "utf8")
);
const iv = (value: string) => Buffer.from(value, "base64url");

describe("protocol vectors (node:crypto)", () => {
	it("derives authKey and sealKey from opaque tokens", () => {
		for (const key of vectors.keys) {
			const authKey = deriveAuthKey(key.token);
			expect(b64url(authKey)).toBe(key.authKey);
			expect(b64url(deriveSealKey(authKey))).toBe(key.sealKey);
		}
	});

	it("hashes the empty body to the well-known SHA-256", () => {
		expect(sha256Hex("")).toBe(vectors.emptyBodySha256);
		expect(vectors.emptyBodySha256).toMatch(/^e3b0c442/);
	});

	it("signs requests over the raw request-target and exact body bytes", () => {
		for (const v of vectors.requests) {
			const authKey = deriveAuthKey(v.token);
			const request = { method: v.method, target: v.target, ts: v.ts, nonce: v.nonce, body: v.body };
			expect(sha256Hex(v.body)).toBe(v.bodySha256);
			expect(requestStringToSign(request)).toBe(v.stringToSign);
			expect(signRequest(authKey, request)).toBe(v.sig);
			expect(verifyRequestSignature(authKey, request, v.sig)).toBe(true);
			expect(
				signedAuthorization(authKey, v.id, v, { ts: v.ts, nonce: v.nonce }).authorization
			).toBe(v.authorization);
			expect(parseAuthorization(v.authorization)).toEqual({ id: v.id, ts: v.ts, nonce: v.nonce, sig: v.sig });
			// Any change to what was signed breaks the signature.
			expect(verifyRequestSignature(authKey, { ...request, target: `${v.target}x` }, v.sig)).toBe(false);
			expect(verifyRequestSignature(authKey, { ...request, body: `${v.body} ` }, v.sig)).toBe(false);
			expect(verifyRequestSignature(authKey, { ...request, ts: v.ts + 1 }, v.sig)).toBe(false);
		}
	});

	it("the percent-encoded query is signed verbatim (no re-serialization)", () => {
		const v = vectors.requests[0];
		expect(v.target).toContain("https%3A%2F%2F");
		const decoded = decodeURIComponent(v.target);
		const authKey = deriveAuthKey(v.token);
		expect(
			verifyRequestSignature(authKey, { method: v.method, target: decoded, ts: v.ts, nonce: v.nonce, body: v.body }, v.sig)
		).toBe(false);
	});

	it("computes and verifies response proofs", () => {
		for (const v of vectors.responses) {
			const authKey = deriveAuthKey(v.token);
			expect(responseProof(authKey, v.nonce, v.status, v.body)).toBe(v.proof);
			expect(verifyResponseProof(authKey, v.nonce, v.status, v.body, v.proof)).toBe(true);
			expect(verifyResponseProof(authKey, v.nonce, v.status + 1, v.body, v.proof)).toBe(false);
			expect(verifyResponseProof(authKey, v.nonce, v.status, `${v.body}x`, v.proof)).toBe(false);
			expect(verifyResponseProof(authKey, v.nonce, v.status, v.body, undefined)).toBe(false);
		}
	});

	it("seals and unseals secrets bound to the request nonce", () => {
		for (const v of vectors.sealed) {
			const sealKey = deriveSealKey(deriveAuthKey(v.token));
			expect(seal(sealKey, v.aad, v.plaintext, iv(v.iv))).toBe(v.sealed);
			expect(unseal(sealKey, v.aad, v.sealed)).toBe(v.plaintext);
			expect(unsealSecrets(sealKey, v.nonce, v.sealed)).toEqual(JSON.parse(v.plaintext));
			expect(() => unseal(sealKey, `${v.aad}x`, v.sealed)).toThrow();
			expect(() => unsealSecrets(sealKey, vectors.requests[2].nonce, v.sealed)).toThrow();
		}
	});

	it("reproduces the pairing bootstrap", () => {
		const p = vectors.pairing;
		expect(normalizePairingCode(p.printed)).toEqual({ port: p.port, code: p.code12 });
		expect(pairingCodeProof(p.code12, p.clientNonce)).toBe(p.codeProof);
		expect(verifyPairingCodeProof(p.code12, p.clientNonce, p.codeProof)).toBe(true);
		expect(verifyPairingCodeProof("K7QFM2XD9WTB", p.clientNonce, p.codeProof)).toBe(false);
		expect(b64url(pairingSealKey(p.code12, p.clientNonce))).toBe(p.sealKey);
		expect(sealPairingToken(p.code12, p.clientNonce, p.pairingId, p.token, iv(p.iv))).toBe(p.sealedToken);
		expect(unseal(pairingSealKey(p.code12, p.clientNonce), p.pairingId, p.sealedToken)).toBe(p.token);
		expect(pairingResponseProof(p.code12, p.clientNonce, p.responseStatus, p.responseBody)).toBe(p.responseProof);
		expect(JSON.parse(p.responseBody)).toEqual({ success: true, pairingId: p.pairingId, sealedToken: p.sealedToken, contractVersion: 3 });
	});

	it("normalizes pairing codes like the extension", () => {
		for (const v of vectors.codeNormalization) {
			const parsed = normalizePairingCode(v.input);
			if (v.code12 === null) {
				// The server also accepts the bare 12 characters; the vectors with a port are all invalid.
				expect(parsed === null || parsed.port === null, v.input).toBe(true);
			} else {
				expect(parsed, v.input).toEqual({ port: v.port, code: v.code12 });
			}
		}
	});

	it("rejects malformed Authorization headers", () => {
		const good = vectors.requests[0].authorization as string;
		for (const bad of [undefined, "", `Bearer ${vectors.keys[0].token}`, good.replace("ts=", "ts=-"), good.replace(/sig=.*/, "sig=short"), `${good}, extra=1`]) {
			expect(parseAuthorization(bad), String(bad)).toBeNull();
		}
	});
});
