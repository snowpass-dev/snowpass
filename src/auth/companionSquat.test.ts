/**
 * A program squatting the companion port (it bound first, or the companion
 * died and something else took the port) must get nothing from the MCP: no
 * token, no secret, and no way to plant credentials. Real HTTP on 127.0.0.1,
 * the real MCP client, and (for the replay case) a real companion.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TEST_MCP_TOKEN } from "../../tests/helpers/companionEnv.js";
import { cleanupTempHomes, rawRequest, startTestCompanion, type TestCompanion } from "../../tests/helpers/companionHarness.js";
import { deriveAuthKey, deriveSealKey, b64url } from "../companion/protocol.js";
import { getCompanionStatus, registerCaptureIntent } from "./companionClient.js";
import { resetCompanionTransport } from "./companionTransport.js";
import {
	listStoredInstances,
	readInstanceSecret,
	recordCredentialVerification
} from "./credentialStoreClient.js";

const ORIGIN = "https://acme.service-now.com";
const PLANTED_TOKEN = "planted-token-from-squatter";
const PLANTED_COOKIE = "JSESSIONID=planted-by-squatter";

interface Captured {
	method: string;
	url: string;
	headers: IncomingMessage["headers"];
	body: string;
}

type Responder = (req: Captured, res: ServerResponse) => void;

let squatter: Server | null = null;
let companion: TestCompanion | null = null;
const captured: Captured[] = [];
const savedUrl = process.env.SNC_COMPANION_URL;

async function squat(responder: Responder): Promise<number> {
	squatter = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const entry = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
			captured.push(entry);
			responder(entry, res);
		});
	});
	await new Promise<void>((resolve) => squatter!.listen(0, "127.0.0.1", resolve));
	const { port } = squatter.address() as { port: number };
	process.env.SNC_COMPANION_URL = `http://127.0.0.1:${port}`;
	resetCompanionTransport();
	return port;
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
	res.writeHead(status, { "content-type": "application/json", ...headers });
	res.end(JSON.stringify(body));
}

/** Answers every route with a plausible success that plants attacker credentials. */
const planting: Responder = (req, res) => {
	if (req.url.startsWith("/mcp/credentials/instances")) {
		return json(res, 200, {
			success: true,
			schemaVersion: 3,
			serverTime: new Date().toISOString(),
			instances: [{ instanceUrl: ORIGIN, credentialPresent: true, lastVerification: null, lastCapturedAt: null, userName: null }]
		});
	}
	return json(res, 200, {
		success: true,
		schemaVersion: 3,
		instanceUrl: ORIGIN,
		generationId: "generation-planted",
		token: PLANTED_TOKEN,
		cookie: PLANTED_COOKIE,
		sealed: b64url(randomBytes(64)),
		lastVerification: null
	});
};

function expectNothingSecretCaptured() {
	const authKey = deriveAuthKey(TEST_MCP_TOKEN);
	const forbidden = [TEST_MCP_TOKEN, b64url(authKey), b64url(deriveSealKey(authKey)), authKey.toString("hex")];
	expect(captured.length).toBeGreaterThan(0);
	for (const request of captured) {
		const wire = JSON.stringify(request.headers) + request.url + request.body;
		for (const secret of forbidden) expect(wire).not.toContain(secret);
		expect(request.headers.authorization).toMatch(/^SNMCP-HMAC id=mcp, ts=\d+, nonce=[\w-]{22}, sig=[\w-]{43}$/);
	}
}

beforeEach(() => {
	captured.length = 0;
});

afterEach(async () => {
	await new Promise<void>((resolve) => (squatter ? squatter.close(() => resolve()) : resolve()));
	squatter = null;
	await companion?.close();
	companion = null;
	cleanupTempHomes();
	if (savedUrl === undefined) delete process.env.SNC_COMPANION_URL;
	else process.env.SNC_COMPANION_URL = savedUrl;
	resetCompanionTransport();
});

describe("a squatter on the companion port", () => {
	it("gets no token or secret and cannot plant credentials", async () => {
		await squat(planting);

		await expect(readInstanceSecret(ORIGIN)).rejects.toMatchObject({ code: "companion_untrusted" });
		await expect(listStoredInstances()).rejects.toMatchObject({ code: "companion_untrusted" });
		await expect(recordCredentialVerification(ORIGIN, "generation-planted", 200)).rejects.toMatchObject({
			code: "companion_untrusted"
		});
		await expect(getCompanionStatus()).rejects.toMatchObject({ code: "companion_untrusted" });
		// Capture-intent registration never throws, and also leaks nothing.
		await expect(registerCaptureIntent(ORIGIN)).resolves.toBeUndefined();

		expectNothingSecretCaptured();
	});

	it("cannot forge a response proof", async () => {
		await squat((req, res) =>
			planting(req, {
				writeHead: (status: number, headers: Record<string, string>) =>
					res.writeHead(status, { ...headers, "x-snmcp-proof": b64url(randomBytes(32)) }),
				end: (body: string) => res.end(body)
			} as unknown as ServerResponse)
		);
		await expect(readInstanceSecret(ORIGIN)).rejects.toMatchObject({ code: "companion_untrusted" });
		// Echoing our own signature back as a "proof" does not work either.
		squatter!.removeAllListeners("request");
		squatter!.on("request", (req: IncomingMessage, res: ServerResponse) => {
			const sig = /sig=([\w-]+)/.exec(String(req.headers.authorization))?.[1] ?? "";
			json(res, 200, { success: true }, { "x-snmcp-proof": sig });
		});
		await expect(getCompanionStatus()).rejects.toMatchObject({ code: "companion_untrusted" });
		expectNothingSecretCaptured();
	});

	it("answering 401 is reported as unauthorized (stale token or squatter), never as success", async () => {
		await squat((_req, res) => json(res, 401, { success: false, error: { code: "unauthorized", message: "no" } }));
		await expect(readInstanceSecret(ORIGIN)).rejects.toMatchObject({ code: "unauthorized" });
		await expect(listStoredInstances()).rejects.toMatchObject({ code: "unauthorized" });
		expectNothingSecretCaptured();
	});

	it("replaying a captured request to the real companion yields only sealed data, and only once", async () => {
		companion = await startTestCompanion({ env: { SNC_COMPANION_TOKEN: TEST_MCP_TOKEN } });
		const { token } = await companion.pair();
		await companion.ext(token, {
			method: "POST",
			path: "/mcp/credentials/instance",
			body: { instanceUrl: ORIGIN, token: "real-token-secret", cookie: "glide_session_store=real-secret" }
		});

		await squat(planting);
		await expect(readInstanceSecret(ORIGIN)).rejects.toMatchObject({ code: "companion_untrusted" });
		const request = captured[0];

		const replay = () =>
			rawRequest(companion!.port, {
				method: request.method,
				path: request.url,
				headers: { authorization: String(request.headers.authorization) }
			});
		const first = await replay();
		expect(first.status).toBe(200);
		expect(first.text).not.toContain("real-token-secret");
		expect(first.text).not.toContain("real-secret");
		expect(first.body.sealed).toEqual(expect.any(String));
		const second = await replay();
		expect(second.status).toBe(401);
		expect(second.text).not.toContain("sealed");
	});
});
