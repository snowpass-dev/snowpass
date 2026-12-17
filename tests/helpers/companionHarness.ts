/**
 * Helpers for companion tests: a temporary companion home, a server on an
 * ephemeral 127.0.0.1 port, and a raw HTTP client that can set any Host,
 * Origin or Authorization header (fetch would normalize some of them).
 *
 * `mcp()` and `ext()` sign every request with the authentication protocol
 * (src/companion/protocol.ts) and record whether the response proof verified
 * (`response.proven`); `pair()` runs the real pairing bootstrap.
 *
 * Nothing here touches the real companion home or the OS keychain: every
 * server uses a temp home and an injected key manager (file keys) unless a
 * test passes its own.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyManager } from "../../src/companion/crypto.js";
import { normalizePairingCode } from "../../src/companion/pairing.js";
import {
	MCP_PRINCIPAL_ID,
	PROOF_HEADER,
	deriveAuthKey,
	deriveSealKey,
	newNonce,
	pairingCodeProof,
	pairingResponseProof,
	pairingSealKey,
	sealSecrets,
	signedAuthorization,
	unseal,
	unsealSecrets,
	verifyResponseProof,
	type SecretPair
} from "../../src/companion/protocol.js";
import { companionPaths, type CompanionPaths } from "../../src/companion/paths.js";
import { startCompanionServer, type CompanionHandle, type CompanionServerOptions } from "../../src/companion/bootstrap.js";

export const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
export const OTHER_EXT_ORIGIN = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

const homes: string[] = [];

export function makeTempHome(prefix = "snmcp-companion-"): { home: string; paths: CompanionPaths; env: NodeJS.ProcessEnv } {
	const home = mkdtempSync(join(tmpdir(), prefix));
	homes.push(home);
	const env: NodeJS.ProcessEnv = { SNC_COMPANION_HOME: home, SNC_COMPANION_KEYCHAIN: "0" };
	return { home, paths: companionPaths(env), env };
}

export function cleanupTempHomes(): void {
	for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
}

export interface RawResponse {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	text: string;
	body: any;
	/** Signed requests only: whether X-Snmcp-Proof verified. */
	proven?: boolean;
	/** Signed requests only: the request nonce (sealed values are bound to it). */
	nonce?: string;
}

export interface RawRequest {
	method?: string;
	path: string;
	headers?: Record<string, string | undefined>;
	/** Object → JSON with content-type; string → sent as-is. */
	body?: unknown;
	/** Omit the default Host header (sends none at all is impossible over HTTP/1.1; this sends the given one). */
	host?: string;
}

export function rawRequest(port: number, options: RawRequest): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const headers: Record<string, string> = { host: options.host ?? `127.0.0.1:${port}` };
		let payload: string | undefined;
		if (options.body !== undefined) {
			payload = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
			if (typeof options.body !== "string") headers["content-type"] = "application/json";
			headers["content-length"] = String(Buffer.byteLength(payload));
		}
		for (const [key, value] of Object.entries(options.headers ?? {})) {
			if (value === undefined) delete headers[key.toLowerCase()];
			else headers[key.toLowerCase()] = value;
		}
		const req = httpRequest(
			{ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers, setHost: false },
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => {
					const text = Buffer.concat(chunks).toString("utf8");
					let body: unknown = null;
					try {
						body = JSON.parse(text);
					} catch {
						body = null;
					}
					resolve({ status: res.statusCode ?? 0, headers: res.headers, text, body });
				});
				res.on("error", reject);
			}
		);
		req.on("error", (error: NodeJS.ErrnoException) => {
			// The server may answer (413) and close before the whole body is written:
			// give the response a moment to arrive before failing.
			if (error.code === "EPIPE" || error.code === "ECONNRESET") setTimeout(() => reject(error), 500);
			else reject(error);
		});
		if (payload !== undefined) req.write(payload);
		req.end();
	});
}

/** Send `options` signed as principal `id` with `token`; verifies the proof. */
export async function signedRequest(
	port: number,
	id: string,
	token: string,
	options: RawRequest & { nonce?: string; ts?: number }
): Promise<RawResponse> {
	const authKey = deriveAuthKey(token);
	const payload =
		options.body === undefined ? "" : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
	const { authorization, nonce } = signedAuthorization(
		authKey,
		id,
		{ method: options.method ?? "GET", target: options.path, body: payload },
		{ nonce: options.nonce, ts: options.ts }
	);
	const response = await rawRequest(port, {
		...options,
		headers: { authorization, ...(options.headers ?? {}) }
	});
	const proof = response.headers[PROOF_HEADER];
	response.proven =
		typeof proof === "string" && verifyResponseProof(authKey, nonce, response.status, response.text, proof);
	response.nonce = nonce;
	return response;
}

/** Open `sealed` from a response to a request signed with `token`. */
export function openSealed(token: string, response: RawResponse): SecretPair {
	return unsealSecrets(deriveSealKey(deriveAuthKey(token)), response.nonce!, response.body.sealed);
}

/** A credential-write body with the secrets sealed for `nonce`. */
export function sealedWriteBody(
	token: string,
	nonce: string,
	body: { instanceUrl?: unknown; token?: string | null; cookie?: string | null; [key: string]: unknown }
): Record<string, unknown> {
	const { token: secretToken = null, cookie = null, ...rest } = body;
	return { ...rest, sealed: sealSecrets(deriveSealKey(deriveAuthKey(token)), nonce, { token: secretToken, cookie }) };
}

/** token → pairingId for every pairing completed through completePairing (so ext() can sign as it). */
const completedPairings = new Map<string, string>();

/** Complete a pairing as the extension would; resolves the raw response and the opened token. */
export async function completePairing(
	port: number,
	printedCode: string,
	origin: string | null = EXT_ORIGIN
): Promise<{ response: RawResponse; token: string | null; proven: boolean }> {
	const code = normalizePairingCode(printedCode)?.code ?? printedCode;
	const clientNonce = newNonce();
	const response = await rawRequest(port, {
		method: "POST",
		path: "/companion/pairing/complete",
		headers: origin ? { origin } : {},
		body: { clientNonce, codeProof: pairingCodeProof(code, clientNonce) }
	});
	const proof = response.headers[PROOF_HEADER];
	const proven =
		typeof proof === "string" &&
		proof === pairingResponseProof(code, clientNonce, response.status, response.text);
	let token: string | null = null;
	if (response.status === 200 && proven) {
		token = unseal(pairingSealKey(code, clientNonce), response.body.pairingId, response.body.sealedToken);
		completedPairings.set(token, response.body.pairingId);
	}
	return { response, token, proven };
}

export interface TestCompanion {
	handle: CompanionHandle;
	port: number;
	paths: CompanionPaths;
	env: NodeJS.ProcessEnv;
	mcpToken: string;
	/** Signed request as the MCP (Origin absent). */
	mcp(options: RawRequest): Promise<RawResponse>;
	/**
	 * Signed request as a paired extension (token from `pair()`), with the
	 * extension Origin. A body with `token`/`cookie` for POST
	 * /mcp/credentials/instance is sealed automatically.
	 */
	ext(token: string, options: RawRequest, origin?: string | null): Promise<RawResponse>;
	/** Pair a fake extension; resolves its token. */
	pair(origin?: string, label?: string): Promise<{ token: string; pairingId: string }>;
	close(): Promise<void>;
}

export async function startTestCompanion(
	overrides: Partial<CompanionServerOptions> & { home?: ReturnType<typeof makeTempHome> } = {}
): Promise<TestCompanion> {
	const temp = overrides.home ?? makeTempHome();
	const env = { ...temp.env, ...(overrides.env ?? {}) };
	const handle = await startCompanionServer({
		port: 0,
		paths: temp.paths,
		version: "1.0.0",
		managedBy: "manual",
		env,
		keys: overrides.keys ?? new KeyManager({ env, keyFile: temp.paths.keyFile, loadKeychain: async () => null }),
		...overrides
	});
	const port = handle.port;
	const { readFileSync } = await import("node:fs");
	const mcpToken = env.SNC_COMPANION_TOKEN ?? readFileSync(temp.paths.mcpToken, "utf8").trim();
	const pairingIds = new Map<string, string>();

	const companion: TestCompanion = {
		handle,
		port,
		paths: temp.paths,
		env,
		mcpToken,
		mcp: (options) => signedRequest(port, MCP_PRINCIPAL_ID, mcpToken, options),
		ext: (token, options, origin = EXT_ORIGIN) => {
			const nonce = newNonce();
			const sealWrite =
				options.path === "/mcp/credentials/instance" &&
				(options.method ?? "GET") === "POST" &&
				options.body !== null &&
				typeof options.body === "object" &&
				("token" in (options.body as object) || "cookie" in (options.body as object));
			return signedRequest(port, pairingIds.get(token) ?? completedPairings.get(token) ?? "unknown-pairing", token, {
				...options,
				nonce,
				body: sealWrite ? sealedWriteBody(token, nonce, options.body as Record<string, unknown>) : options.body,
				headers: { ...(origin ? { origin } : {}), ...(options.headers ?? {}) }
			});
		},
		async pair(origin = EXT_ORIGIN, label?: string) {
			const started = await companion.mcp({
				method: "POST",
				path: "/companion/pairing/start",
				body: label ? { label } : {}
			});
			const completed = await completePairing(port, started.body.code, origin);
			if (completed.response.status !== 200 || !completed.token)
				throw new Error(`pairing failed: ${completed.response.text}`);
			pairingIds.set(completed.token, completed.response.body.pairingId);
			return { token: completed.token, pairingId: completed.response.body.pairingId };
		},
		close: () => handle.close()
	};
	return companion;
}
