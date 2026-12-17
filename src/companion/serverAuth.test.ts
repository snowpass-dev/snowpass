/**
 * The companion side of the authentication protocol, over real HTTP: signed
 * requests, response proofs, replay and clock-window rejection, sealed
 * secrets, capture intents, and the 503 `starting` window.
 */
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
	EXT_ORIGIN,
	cleanupTempHomes,
	rawRequest,
	signedRequest,
	startTestCompanion,
	type TestCompanion
} from "../../tests/helpers/companionHarness.js";
import { AuthRegistry } from "./auth.js";
import { MCP_TOKEN_PREFIX } from "./constants.js";
import {
	MCP_PRINCIPAL_ID,
	PROOF_HEADER,
	deriveAuthKey,
	deriveSealKey,
	sealSecrets,
	signedAuthorization
} from "./protocol.js";
import { CAPTURE_INTENT_TTL_MS, createRequestHandler } from "./server.js";

const A = "https://acme.service-now.com";
const running: TestCompanion[] = [];

async function start(...args: Parameters<typeof startTestCompanion>) {
	const before = Date.now();
	const companion = await startTestCompanion(...args);
	startTimes.set(companion, before);
	running.push(companion);
	return companion;
}

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
	const { mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "snmcp-auth-"));
	tempDirs.push(dir);
	return dir;
}

/** A time before the companion's auth registry opened. */
const startTimes = new WeakMap<TestCompanion, number>();
function startedAt(c: TestCompanion): number {
	return startTimes.get(c)!;
}

afterEach(async () => {
	for (const companion of running.splice(0)) await companion.close();
	cleanupTempHomes();
	const { rmSync } = await import("node:fs");
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function expectError(response: { status: number; body: any }, status: number, code: string) {
	expect(response.status, JSON.stringify(response.body)).toBe(status);
	expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
}

describe("signed requests", () => {
	it("proves every response to an authenticated request, errors included", async () => {
		const c = await start();
		const { token } = await c.pair();
		const proven = [
			await c.mcp({ path: "/companion/status" }),
			await c.mcp({ path: "/nope" }), // 404
			await c.mcp({ method: "PUT", path: "/mcp/credentials/instance" }), // 405
			await c.mcp({ method: "POST", path: "/mcp/credentials/instance", body: {} }), // 403 role
			await c.mcp({ path: "/mcp/credentials/instance" }), // 400
			await c.mcp({ path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` }), // 404 not_found
			await c.ext(token, { path: "/mcp/credentials/instances" }, "chrome-extension://otherotherotherotherotherotherot") // 403 origin pin
		];
		expect(proven.map((r) => r.status)).toEqual([200, 404, 405, 403, 400, 404, 403]);
		for (const r of proven) expect(r.proven, `${r.status} ${r.text}`).toBe(true);
	});

	it("never proves a 401, and gives no detail about why", async () => {
		const c = await start();
		const wrong = await signedRequest(c.port, MCP_PRINCIPAL_ID, `${MCP_TOKEN_PREFIX}${"w".repeat(43)}`, { path: "/companion/status" });
		expectError(wrong, 401, "unauthorized");
		expect(wrong.headers[PROOF_HEADER]).toBeUndefined();
		const unknownId = await signedRequest(c.port, "no-such-pairing", c.mcpToken, { path: "/companion/status" });
		expectError(unknownId, 401, "unauthorized");
		expect(unknownId.body.error.message).toBe(wrong.body.error.message);
	});

	it("rejects a replayed request (same nonce) and a request outside the ±120 s window", async () => {
		const c = await start();
		const authKey = deriveAuthKey(c.mcpToken);
		const signed = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/companion/status", body: "" });
		const send = (authorization: string) =>
			rawRequest(c.port, { path: "/companion/status", headers: { authorization } });
		expect((await send(signed.authorization)).status).toBe(200);
		expectError(await send(signed.authorization), 401, "unauthorized");

		for (const skew of [-121_000, 121_000]) {
			const old = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/companion/status", body: "" }, { ts: Date.now() + skew });
			expectError(await send(old.authorization), 401, "unauthorized");
		}
	});

	it("binds the signature to the method, the raw request-target and the body bytes", async () => {
		const c = await start();
		const authKey = deriveAuthKey(c.mcpToken);
		const target = `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}`;
		const forOther = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/mcp/credentials/instances", body: "" });
		expectError(await rawRequest(c.port, { path: target, headers: { authorization: forOther.authorization } }), 401, "unauthorized");
		// The decoded form of the same query is a different request-target.
		const decoded = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: decodeURIComponent(target), body: "" });
		expectError(await rawRequest(c.port, { path: target, headers: { authorization: decoded.authorization } }), 401, "unauthorized");
		const body = JSON.stringify({ confirm: true });
		const forEmpty = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "POST", target: "/companion/reset", body: "" });
		expectError(await rawRequest(c.port, { method: "POST", path: "/companion/reset", body, headers: { authorization: forEmpty.authorization, "content-type": "application/json" } }), 401, "unauthorized");
		const asGet = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/companion/reset", body });
		expectError(await rawRequest(c.port, { method: "POST", path: "/companion/reset", body, headers: { authorization: asGet.authorization, "content-type": "application/json" } }), 401, "unauthorized");
	});

	it("answers 429 rate_limited (proven) when the replay cache is full, instead of evicting", async () => {
		const pairings = { listPairings: () => ({}), savePairings: async () => undefined };
		const { mkdtempSync, rmSync } = await import("node:fs");
		const { tmpdir } = await import("node:os");
		const { join } = await import("node:path");
		const dir = mkdtempSync(join(tmpdir(), "snmcp-auth-"));
		try {
			const token = `${MCP_TOKEN_PREFIX}${"r".repeat(43)}`;
			const auth = await AuthRegistry.open({ mcpTokenFile: join(dir, "mcp.token"), store: pairings, env: { SNC_COMPANION_TOKEN: token }, maxNonces: 2 });
			const authKey = deriveAuthKey(token);
			const one = () => {
				const { authorization } = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/x", body: "" });
				const pre = auth.precheck(authorization);
				if (!("parts" in pre)) throw new Error("precheck failed");
				return auth.verify(pre, { method: "GET", target: "/x", body: "" });
			};
			expect(one()).toMatchObject({ role: "mcp" });
			expect(one()).toMatchObject({ role: "mcp" });
			expect(one()).toMatchObject({ status: 429, code: "rate_limited" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refuses a request signed before this companion started (replay across a restart)", async () => {
		const c = await start();
		const authKey = deriveAuthKey(c.mcpToken);
		const sendAt = (ts: number) => {
			const { authorization } = signedAuthorization(authKey, MCP_PRINCIPAL_ID, { method: "GET", target: "/companion/status", body: "" }, { ts });
			return rawRequest(c.port, { path: "/companion/status", headers: { authorization } });
		};
		// Inside the ±120 s window, but from before the start (beyond the 1 s allowance).
		expectError(await sendAt(startedAt(c) - 5_000), 401, "unauthorized");
		expect((await sendAt(Date.now())).status).toBe(200);

		// The same captured header: accepted by the first process, refused by its successor.
		let now = 1_800_000_000_000;
		const dir = await tempDir();
		const token = `${MCP_TOKEN_PREFIX}${"b".repeat(43)}`;
		const open = () =>
			AuthRegistry.open({ mcpTokenFile: `${dir}/mcp.token`, store: { listPairings: () => ({}), savePairings: async () => undefined }, env: { SNC_COMPANION_TOKEN: token }, clock: () => now });
		const first = await open();
		now += 10_000;
		const header = signedAuthorization(deriveAuthKey(token), MCP_PRINCIPAL_ID, { method: "POST", target: "/companion/reset", body: "{}" }, { ts: now });
		expect(first.precheck(header.authorization)).toHaveProperty("parts");
		now += 20_000; // the companion is killed and restarted 20 s later
		const second = await open();
		expect(second.precheck(header.authorization)).toMatchObject({ status: 401 });
		// A request signed within the 1 s allowance before the start is still accepted.
		const justBefore = signedAuthorization(deriveAuthKey(token), MCP_PRINCIPAL_ID, { method: "GET", target: "/x", body: "" }, { ts: now - 900 });
		expect(second.precheck(justBefore.authorization)).toHaveProperty("parts");
	});
});

describe("robustness", () => {
	it("answers 400 to a request-target that is not a path, and keeps serving", async () => {
		const c = await start();
		const { connect } = await import("node:net");
		const raw = (target: string, method = "GET") =>
			new Promise<string>((resolve, reject) => {
				const socket = connect(c.port, "127.0.0.1", () => {
					socket.end(`${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1:${c.port}\r\nConnection: close\r\n\r\n`);
				});
				let data = "";
				socket.on("data", (chunk) => (data += chunk));
				socket.on("end", () => resolve(data));
				socket.on("error", reject);
			});
		for (const [target, method] of [["http://[", "GET"], ["//a:x/", "GET"], ["*", "OPTIONS"], ["http://127.0.0.1/health", "GET"], ["//health", "GET"]]) {
			const answer = await raw(target, method);
			expect(answer, target).toMatch(/^HTTP\/1\.1 400 /);
			expect(answer, target).toContain("invalid_request_target");
		}
		expect((await rawRequest(c.port, { path: "/health" })).status).toBe(200);
		expect((await fetch(`http://127.0.0.1:${c.port}//a:x/`)).status).toBe(400);
		expect((await c.mcp({ path: "/companion/status" })).status).toBe(200);
	});

	it("contains a failure outside the request pipeline (no unhandled rejection, the socket ends)", async () => {
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown) => rejections.push(reason);
		process.on("unhandledRejection", onRejection);
		const logger = {
			debug: () => {
				throw new Error("logger exploded");
			},
			info: () => undefined,
			warn: () => undefined,
			error: () => undefined
		};
		const handler = createRequestHandler({
			port: () => server.address() && (server.address() as { port: number }).port,
			version: "1.0.0",
			managedBy: "manual",
			logger: logger as never,
			runtime: () => null,
			requestShutdown: () => undefined
		});
		const server = createServer(handler);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const { port } = server.address() as { port: number };
			const response = await rawRequest(port, { path: "/health" });
			expect(response.status).toBe(200);
			await new Promise((r) => setTimeout(r, 50));
			expect(rejections).toEqual([]);
		} finally {
			process.off("unhandledRejection", onRejection);
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

describe("pairings", () => {
	it("restores an evicted pairing when the encrypted save fails", async () => {
		const dir = await tempDir();
		let failSave = false;
		const evicted: string[] = [];
		const auth = await AuthRegistry.open({
			mcpTokenFile: `${dir}/mcp.token`,
			store: {
				listPairings: () => ({}),
				savePairings: async () => {
					if (failSave) throw new Error("disk full");
				}
			},
			env: { SNC_COMPANION_TOKEN: `${MCP_TOKEN_PREFIX}${"e".repeat(43)}` },
			onEvict: (p) => evicted.push(p.id)
		});
		for (let i = 0; i < 5; i++) await auth.add(EXT_ORIGIN, `p${i}`);
		const before = auth.list().map((p) => p.id).sort();
		failSave = true;
		await expect(auth.add(EXT_ORIGIN, "sixth")).rejects.toThrow("disk full");
		expect(auth.list().map((p) => p.id).sort()).toEqual(before);
		expect(evicted).toEqual([]);
		failSave = false;
		const sixth = await auth.add(EXT_ORIGIN, "sixth");
		expect(sixth.evicted).not.toBeNull();
		expect(evicted).toEqual([sixth.evicted!.id]);
		expect(auth.count).toBe(5);
	});
});

describe("sealed secrets", () => {
	it("refuses plaintext token/cookie in a credential write, and a seal for another nonce", async () => {
		const c = await start();
		const { token, pairingId } = await c.pair();
		const plain = await signedRequest(c.port, pairingId, token, {
			method: "POST",
			path: "/mcp/credentials/instance",
			headers: { origin: EXT_ORIGIN },
			body: { instanceUrl: A, token: "t", cookie: null }
		});
		expectError(plain, 400, "credentials_invalid");
		expect(plain.proven).toBe(true);

		const sealKey = deriveSealKey(deriveAuthKey(token));
		const wrongNonce = sealSecrets(sealKey, "AAAAAAAAAAAAAAAAAAAAAA", { token: "t", cookie: null });
		expectError(
			await signedRequest(c.port, pairingId, token, { method: "POST", path: "/mcp/credentials/instance", headers: { origin: EXT_ORIGIN }, body: { instanceUrl: A, sealed: wrongNonce } }),
			400,
			"credentials_invalid"
		);
		expect(c.handle.store.instanceCount).toBe(0);
	});
});

describe("capture intents", () => {
	it("mcp registers, ext lists, a successful write consumes, and intents expire", async () => {
		let now = Date.parse("2026-12-16T00:00:00.000Z");
		const c = await start({ now: () => new Date(now) });
		const { token } = await c.pair();
		const registered = await c.mcp({ method: "POST", path: "/companion/capture-intents", body: { instanceUrl: `${A}/` } });
		expect(registered.body).toEqual({ success: true, instanceUrl: A, expiresAt: new Date(now + CAPTURE_INTENT_TTL_MS).toISOString() });
		const listed = await c.ext(token, { path: "/companion/capture-intents" });
		expect(listed.proven).toBe(true);
		expect(listed.body).toEqual({ success: true, intents: [{ instanceUrl: A, expiresAt: registered.body.expiresAt }] });

		// Roles: only the MCP registers, only the extension lists.
		expectError(await c.ext(token, { method: "POST", path: "/companion/capture-intents", body: { instanceUrl: A } }), 403, "forbidden_role");
		expectError(await c.mcp({ path: "/companion/capture-intents" }), 403, "forbidden_role");
		expectError(await c.mcp({ method: "POST", path: "/companion/capture-intents", body: { instanceUrl: "nope" } }), 400, "instance_url_invalid");

		expect((await c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl: A, token: "t", cookie: null } })).status).toBe(200);
		expect((await c.ext(token, { path: "/companion/capture-intents" })).body.intents).toEqual([]);

		await c.mcp({ method: "POST", path: "/companion/capture-intents", body: { instanceUrl: A } });
		now += CAPTURE_INTENT_TTL_MS;
		expect((await c.ext(token, { path: "/companion/capture-intents" })).body.intents).toEqual([]);
	});

	it("an extension sees only its own pairing in status", async () => {
		const c = await start();
		const one = await c.pair(EXT_ORIGIN, "one");
		await c.pair(EXT_ORIGIN, "two");
		const status = await c.ext(one.token, { path: "/companion/status" });
		expect(status.body.pairings.map((p: { id: string }) => p.id)).toEqual([one.pairingId]);
		expect((await c.mcp({ path: "/companion/status" })).body.pairings).toHaveLength(2);
	});
});

describe("startup window", () => {
	it("answers 503 starting (unproven) everywhere but /health until the runtime is ready", async () => {
		let port = 0;
		const handler = createRequestHandler({
			port: () => port,
			version: "1.0.0",
			managedBy: "manual",
			runtime: () => null,
			requestShutdown: () => undefined
		});
		const server = createServer(handler);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		port = (server.address() as { port: number }).port;
		try {
			const health = await rawRequest(port, { path: "/health" });
			expect(health.body).toMatchObject({ service: "servicenow-mcp-companion", state: "starting" });
			for (const path of ["/companion/status", "/companion/pairing/complete", "/nope"]) {
				const res = await rawRequest(port, { path, method: path.endsWith("complete") ? "POST" : "GET" });
				expectError(res, 503, "starting");
				expect(res.headers[PROOF_HEADER]).toBeUndefined();
			}
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
