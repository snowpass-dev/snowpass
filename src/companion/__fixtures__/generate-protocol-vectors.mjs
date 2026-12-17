#!/usr/bin/env node
/**
 * Writes protocol-vectors.json: fixed-input test vectors for the companion
 * authentication protocol (contract v3). The companion (src/companion/protocol.ts,
 * node:crypto) and the extension (extension/lib/companion.js, WebCrypto) must
 * both reproduce every value.
 *
 * This generator is a deliberately separate, minimal implementation written
 * straight from the spec in src/auth/contracts/credential-store-v3.json
 * ("authentication"), so the vectors are not just the server's own output.
 *
 *   node src/companion/__fixtures__/generate-protocol-vectors.mjs
 */
import { createCipheriv, createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest();
const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const bytes = (start, length) => Buffer.from(Array.from({ length }, (_, i) => (start + i) & 0xff));

const authKey = (token) => hmac(Buffer.from(token, "utf8"), "snmcp-auth-v1");
const sealKey = (key) => hmac(key, "snmcp-seal-v1");

function seal(key, aad, plaintext, iv) {
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(Buffer.from(aad, "utf8"));
	const ct = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final()]);
	return b64url(Buffer.concat([iv, ct, cipher.getAuthTag()]));
}

function request({ name, id, token, method, target, ts, nonce, body }) {
	const key = authKey(token);
	const bodySha256 = sha256Hex(Buffer.from(body, "utf8"));
	const stringToSign = `SNMCP-v1\n${method}\n${target}\n${ts}\n${nonce}\n${bodySha256}`;
	const sig = b64url(hmac(key, stringToSign));
	return {
		name,
		id,
		token,
		method,
		target,
		ts,
		nonce,
		body,
		bodySha256,
		stringToSign,
		sig,
		authorization: `SNMCP-HMAC id=${id}, ts=${ts}, nonce=${nonce}, sig=${sig}`
	};
}

function response({ name, token, nonce, status, body }) {
	const key = authKey(token);
	const message = `SNMCP-v1-resp\n${nonce}\n${status}\n${sha256Hex(Buffer.from(body, "utf8"))}`;
	return { name, token, nonce, status, body, proof: b64url(hmac(key, message)) };
}

const MCP_TOKEN = "snmcp_mcp_VectorMcpToken0123456789abcdefghijklmnopq";
const EXT_TOKEN = "snmcp_ext_VectorExtToken0123456789abcdefghijklmnopq";
const PAIRING_ID = "6f1c2a9e-0000-4000-8000-000000000001";
const TS = 1797000000000;
const ORIGIN = "https://acme.service-now.com";
const NONCE_READ = b64url(bytes(0x10, 16));
const NONCE_WRITE = b64url(bytes(0x20, 16));
const NONCE_STATUS = b64url(bytes(0x30, 16));
const NONCE_TOMBSTONE = b64url(bytes(0x40, 16));

const keys = [MCP_TOKEN, EXT_TOKEN].map((token) => ({
	token,
	authKey: b64url(authKey(token)),
	sealKey: b64url(sealKey(authKey(token)))
}));

// Sealed values: AES-256-GCM under the principal's sealKey, AAD bound to the request nonce.
const secret = JSON.stringify({ token: "vector-g_ck-0001", cookie: "JSESSIONID=ABC123; glide_user_route=glide.xyz" });
const tombstone = JSON.stringify({ token: null, cookie: null });
const sealed = [
	{
		name: "secret read response (mcp)",
		token: MCP_TOKEN,
		nonce: NONCE_READ,
		aad: `snmcp-seal-v1\n${NONCE_READ}`,
		iv: b64url(bytes(0xa0, 12)),
		plaintext: secret
	},
	{
		name: "credential write request (ext)",
		token: EXT_TOKEN,
		nonce: NONCE_WRITE,
		aad: `snmcp-seal-v1\n${NONCE_WRITE}`,
		iv: b64url(bytes(0xb0, 12)),
		plaintext: JSON.stringify({ token: "vector-g_ck-0002", cookie: null })
	},
	{
		name: "tombstone read response (mcp)",
		token: MCP_TOKEN,
		nonce: NONCE_TOMBSTONE,
		aad: `snmcp-seal-v1\n${NONCE_TOMBSTONE}`,
		iv: b64url(bytes(0xc0, 12)),
		plaintext: tombstone
	}
].map((v) => ({
	...v,
	sealed: seal(sealKey(authKey(v.token)), v.aad, v.plaintext, Buffer.from(v.iv, "base64url"))
}));

const writeBody = JSON.stringify({ instanceUrl: ORIGIN, sealed: sealed[1].sealed, userName: "admin" });

const requests = [
	request({
		name: "secret read with a percent-encoded instanceUrl query, empty body",
		id: "mcp",
		token: MCP_TOKEN,
		method: "GET",
		target: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(ORIGIN)}`,
		ts: TS,
		nonce: NONCE_READ,
		body: ""
	}),
	request({
		name: "credential write from the extension (sealed secrets in the body)",
		id: PAIRING_ID,
		token: EXT_TOKEN,
		method: "POST",
		target: "/mcp/credentials/instance",
		ts: TS + 1,
		nonce: NONCE_WRITE,
		body: writeBody
	}),
	request({
		name: "status, empty body",
		id: "mcp",
		token: MCP_TOKEN,
		method: "GET",
		target: "/companion/status",
		ts: TS + 2,
		nonce: NONCE_STATUS,
		body: ""
	})
];

const readBody = JSON.stringify({
	success: true,
	schemaVersion: 3,
	instanceUrl: ORIGIN,
	generationId: "gen-vector-0001",
	sealed: sealed[0].sealed,
	lastVerification: null
});
const responses = [
	response({ name: "secret read 200", token: MCP_TOKEN, nonce: NONCE_READ, status: 200, body: readBody }),
	response({
		name: "credential write 200",
		token: EXT_TOKEN,
		nonce: NONCE_WRITE,
		status: 200,
		body: JSON.stringify({ success: true, schemaVersion: 3, instanceUrl: ORIGIN, generationId: "gen-vector-0002" })
	}),
	response({
		name: "authenticated 404 error envelope",
		token: MCP_TOKEN,
		nonce: NONCE_STATUS,
		status: 404,
		body: JSON.stringify({ success: false, error: { code: "not_found", message: "No credentials" } })
	}),
	response({ name: "empty body", token: MCP_TOKEN, nonce: NONCE_STATUS, status: 202, body: "" })
];

// Pairing bootstrap.
const CODE12 = "K7QFM2XD9WTA";
const CLIENT_NONCE = b64url(bytes(0x50, 16));
const codeKey = Buffer.from(CODE12, "utf8");
const codeProof = b64url(hmac(codeKey, `snmcp-pair-v1\n${CLIENT_NONCE}`));
const pairSealKey = hmac(codeKey, `snmcp-pair-seal-v1\n${CLIENT_NONCE}`);
const pairIv = bytes(0xd0, 12);
const sealedToken = seal(pairSealKey, PAIRING_ID, EXT_TOKEN, pairIv);
const pairBody = JSON.stringify({ success: true, pairingId: PAIRING_ID, sealedToken, contractVersion: 3 });
const pairRespKey = hmac(codeKey, "snmcp-pair-v1-resp");
const pairProof = b64url(hmac(pairRespKey, `${CLIENT_NONCE}\n200\n${sha256Hex(Buffer.from(pairBody, "utf8"))}`));

const pairing = {
	printed: "47600-K7QF-M2XD-9WTA",
	port: 47600,
	code12: CODE12,
	clientNonce: CLIENT_NONCE,
	codeProofMessage: `snmcp-pair-v1\n${CLIENT_NONCE}`,
	codeProof,
	requestBody: JSON.stringify({ clientNonce: CLIENT_NONCE, codeProof }),
	sealKey: b64url(pairSealKey),
	iv: b64url(pairIv),
	pairingId: PAIRING_ID,
	token: EXT_TOKEN,
	sealedToken,
	responseStatus: 200,
	responseBody: pairBody,
	responseKey: b64url(pairRespKey),
	responseProof: pairProof
};

const codeNormalization = [
	{ input: "47600-K7QF-M2XD-9WTA", port: 47600, code12: "K7QFM2XD9WTA" },
	{ input: "  51234-k7qf-m2xd-9wta ", port: 51234, code12: "K7QFM2XD9WTA" },
	{ input: "47600 K7QF M2XD 9WTA", port: 47600, code12: "K7QFM2XD9WTA" },
	{ input: "47600-K7QFM2XD9WTA", port: 47600, code12: "K7QFM2XD9WTA" },
	{ input: "47600-K7QF-MLXO-9WTI", port: 47600, code12: "K7QFM1X09WT1" },
	{ input: "47600-K7QF-M2XD", port: null, code12: null },
	{ input: "K7QF-M2XD-9WTA", port: null, code12: null },
	{ input: "47600-K7QF-M2XD-9WTAZ", port: null, code12: null },
	{ input: "47600-K7QF-M2XD-9WUA", port: null, code12: null },
	{ input: "0-K7QF-M2XD-9WTA", port: null, code12: null },
	{ input: "70000-K7QF-M2XD-9WTA", port: null, code12: null },
	{ input: "", port: null, code12: null }
];

const vectors = {
	description:
		"Companion authentication protocol (contract v3) test vectors. Generated by generate-protocol-vectors.mjs; consumed by src/companion/protocol.test.ts and extension/test/companion.test.js. base64url everywhere (no padding); hex for SHA-256 body digests.",
	emptyBodySha256: sha256Hex(Buffer.alloc(0)),
	keys,
	requests,
	responses,
	sealed,
	pairing,
	codeNormalization
};

const out = new URL("./protocol-vectors.json", import.meta.url);
writeFileSync(out, `${JSON.stringify(vectors, null, 2)}\n`);
process.stdout.write(`wrote ${out.pathname}\n`);
