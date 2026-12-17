/**
 * Companion HTTP server: transport security (Host, Origin, CORS, roles, body
 * limits) and every route's happy and error paths, over real HTTP on an
 * ephemeral 127.0.0.1 port with a temporary home.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	EXT_ORIGIN,
	OTHER_EXT_ORIGIN,
	cleanupTempHomes,
	completePairing,
	makeTempHome,
	openSealed,
	rawRequest,
	signedRequest,
	startTestCompanion,
	type TestCompanion
} from "../../tests/helpers/companionHarness.js";

const A = "https://acme.service-now.com";
const B = "https://beta.service-now.com";
const running: TestCompanion[] = [];

async function start(...args: Parameters<typeof startTestCompanion>) {
	const companion = await startTestCompanion(...args);
	running.push(companion);
	return companion;
}

afterEach(async () => {
	for (const companion of running.splice(0)) await companion.close();
	cleanupTempHomes();
});

function expectError(response: { status: number; body: any }, status: number, code: string) {
	expect(response.status, JSON.stringify(response.body)).toBe(status);
	expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
}

const write = (c: TestCompanion, token: string, body: unknown, origin?: string | null) =>
	c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body }, origin);

describe("startup files", () => {
	it("writes endpoint.json with the bound port, an owner-only mcp.token, and removes endpoint.json on close", async () => {
		const c = await start();
		const endpoint = JSON.parse(readFileSync(c.paths.endpoint, "utf8"));
		expect(endpoint).toEqual({ port: c.port, pid: process.pid, version: "1.0.0", startedAt: expect.any(String), managedBy: "manual" });
		expect(c.mcpToken).toMatch(/^snmcp_mcp_[A-Za-z0-9_-]{43}$/);
		if (process.platform !== "win32") {
			expect(statSync(c.paths.mcpToken).mode & 0o777).toBe(0o600);
			expect(statSync(c.paths.home).mode & 0o777).toBe(0o700);
		}
		await c.close();
		expect(existsSync(c.paths.endpoint)).toBe(false);
	});

	it("reuses mcp.token across restarts", async () => {
		const home = makeTempHome();
		const first = await start({ home });
		await first.close();
		const second = await start({ home });
		expect(second.mcpToken).toBe(first.mcpToken);
	});
});

describe("transport security", () => {
	it("answers /health without a token", async () => {
		const c = await start({ managedBy: "spawn" });
		const res = await rawRequest(c.port, { path: "/health" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ service: "servicenow-mcp-companion", version: "1.0.0", contractVersion: 3, managedBy: "spawn", state: "ready" });
	});

	it("rejects a foreign Host header (DNS rebinding) before anything else", async () => {
		const c = await start();
		for (const host of ["evil.example:1234", `evil.example:${c.port}`, "127.0.0.1:1", `127.0.0.2:${c.port}`]) {
			expectError(await rawRequest(c.port, { path: "/health", host }), 403, "host_rejected");
		}
		expect((await rawRequest(c.port, { path: "/health", host: `localhost:${c.port}` })).status).toBe(200);
	});

	it("accepts --allow-host names", async () => {
		const c = await start({ allowHosts: ["companion.local"] });
		expect((await rawRequest(c.port, { path: "/health", host: `companion.local:${c.port}` })).status).toBe(200);
	});

	it("answers OPTIONS with 403 and never sends CORS headers", async () => {
		const c = await start();
		const preflight = await rawRequest(c.port, {
			method: "OPTIONS",
			path: "/mcp/credentials/instance",
			headers: { origin: EXT_ORIGIN, "access-control-request-method": "POST" }
		});
		expectError(preflight, 403, "preflight_rejected");
		const health = await rawRequest(c.port, { path: "/health", headers: { origin: EXT_ORIGIN } });
		for (const res of [preflight, health]) {
			expect(Object.keys(res.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
		}
		expect(health.headers["cache-control"]).toBe("no-store");
	});

	it("allows an absent Origin for both roles (Chrome sends none on extension GETs)", async () => {
		const c = await start();
		const { token } = await c.pair();
		expect((await c.mcp({ path: "/mcp/credentials/instances" })).status).toBe(200);
		expect((await c.ext(token, { path: "/mcp/credentials/instances" }, null)).status).toBe(200);
	});

	it("rejects web Origins, and an ext token from an Origin other than its pinned one", async () => {
		const c = await start();
		const { token } = await c.pair(EXT_ORIGIN);
		for (const origin of ["https://evil.example", "null", "http://127.0.0.1", "moz-extension://abc"]) {
			expectError(await c.mcp({ path: "/mcp/credentials/instances", headers: { origin } }), 403, "origin_rejected");
			expectError(await rawRequest(c.port, { path: "/health", headers: { origin } }), 403, "origin_rejected");
		}
		expectError(await c.ext(token, { path: "/mcp/credentials/instances" }, OTHER_EXT_ORIGIN), 403, "origin_rejected");
		expect((await c.ext(token, { path: "/mcp/credentials/instances" }, EXT_ORIGIN)).status).toBe(200);
	});

	it("requires a valid signed request everywhere else (401) and the right role (403)", async () => {
		const c = await start();
		const { token } = await c.pair();
		expectError(await rawRequest(c.port, { path: "/mcp/credentials/instances" }), 401, "unauthorized");
		// A raw bearer token, even the right one, is not accepted any more.
		expectError(await rawRequest(c.port, { path: "/companion/status", headers: { authorization: `Bearer ${c.mcpToken}` } }), 401, "unauthorized");
		expectError(await rawRequest(c.port, { path: "/companion/status", headers: { authorization: c.mcpToken } }), 401, "unauthorized");

		// ext cannot read secrets, record verification, start pairing or shut down.
		for (const [method, path] of [
			["GET", `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}`],
			["POST", "/mcp/credentials/instance/verification"],
			["POST", "/companion/pairing/start"],
			["GET", "/companion/pairing/status?code=K7QFM2XD9WTA"],
			["POST", "/companion/capture-intents"],
			["POST", "/companion/shutdown"],
			["POST", "/companion/rotate-key"],
			["POST", "/companion/reset"]
		] as const) {
			expectError(await c.ext(token, { method, path, body: method === "POST" ? {} : undefined }), 403, "forbidden_role");
		}
		// mcp cannot write credentials.
		expectError(
			await c.mcp({ method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl: A, token: "t" } }),
			403,
			"forbidden_role"
		);
	});

	it("limits bodies to 1 MiB, JSON only", async () => {
		const c = await start();
		const { token } = await c.pair();
		const big = { instanceUrl: A, token: "x".repeat(1024 * 1024 + 10) };
		expectError(await write(c, token, big), 413, "payload_too_large");
		expectError(await c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: "{nope", headers: { "content-type": "application/json" } }), 400, "invalid_json");
		expectError(await c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: "[]", headers: { "content-type": "application/json" } }), 400, "invalid_body");
		expectError(await c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: "instanceUrl=x", headers: { "content-type": "text/plain" } }), 415, "unsupported_media_type");
	});

	it("answers unknown routes 404 and wrong methods 405", async () => {
		const c = await start();
		expectError(await c.mcp({ path: "/nope" }), 404, "route_not_found");
		expectError(await c.mcp({ method: "PUT", path: "/mcp/credentials/instance" }), 405, "method_not_allowed");
		// The obsolete aggregate route is simply gone.
		expectError(await c.mcp({ path: "/mcp/credentials" }), 404, "route_not_found");
	});
});

describe("credential routes", () => {
	it("writes (ext), lists (both), reads secrets (mcp) and deletes (both) with the frozen shapes", async () => {
		const c = await start();
		const { token } = await c.pair();
		const written = await write(c, token, { instanceUrl: `${A}/`, token: "tok-a", cookie: "JSESSIONID=a", userName: "admin" });
		expect(written.status).toBe(200);
		expect(Object.keys(written.body).sort()).toEqual(["generationId", "instanceUrl", "schemaVersion", "success"]);
		expect(written.body).toMatchObject({ success: true, schemaVersion: 3, instanceUrl: A });

		await write(c, token, { instanceUrl: B, token: "tok-b", cookie: null });
		for (const list of [await c.mcp({ path: "/mcp/credentials/instances" }), await c.ext(token, { path: "/mcp/credentials/instances" }, null)]) {
			expect(list.status).toBe(200);
			expect(list.body).toEqual({
				success: true,
				schemaVersion: 3,
				serverTime: expect.any(String),
				instances: [
					{ instanceUrl: A, credentialPresent: true, lastVerification: null, lastCapturedAt: expect.any(String), userName: "admin" },
					{ instanceUrl: B, credentialPresent: true, lastVerification: null, lastCapturedAt: expect.any(String), userName: null }
				]
			});
			for (const secret of ["tok-a", "tok-b", "JSESSIONID", written.body.generationId]) expect(list.text).not.toContain(secret);
		}

		const read = await c.mcp({ path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` });
		expect(read.body).toEqual({
			success: true,
			schemaVersion: 3,
			instanceUrl: A,
			generationId: written.body.generationId,
			sealed: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
			lastVerification: null
		});
		expect(read.proven).toBe(true);
		for (const secret of ["tok-a", "JSESSIONID"]) expect(read.text).not.toContain(secret);
		expect(openSealed(c.mcpToken, read)).toEqual({ token: "tok-a", cookie: "JSESSIONID=a" });

		const removed = await c.ext(token, { method: "DELETE", path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` });
		expect(removed.body).toEqual({ success: true, instanceUrl: A, deleted: true });
		const again = await c.mcp({ method: "DELETE", path: "/mcp/credentials/instance", body: { instanceUrl: A } });
		expect(again.body).toEqual({ success: true, instanceUrl: A, deleted: false });
		expectError(await c.mcp({ path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` }), 404, "not_found");
	});

	it("ignores a caller-supplied generationId and keeps the generation for an identical capture", async () => {
		const c = await start();
		const { token } = await c.pair();
		const first = await write(c, token, { instanceUrl: A, token: "same", cookie: "same" });
		const second = await write(c, token, { instanceUrl: A, token: "same", cookie: "same", generationId: "caller-controlled" });
		expect(second.body.generationId).toBe(first.body.generationId);
		const changed = await write(c, token, { instanceUrl: A, token: "other", cookie: "same" });
		expect(changed.body.generationId).not.toBe(first.body.generationId);
	});

	it("records verification: 2xx accepted, 401 tombstone (200 with null secrets), 409 stale, 400 other", async () => {
		const c = await start();
		const { token } = await c.pair();
		const { body } = await write(c, token, { instanceUrl: A, token: "t", cookie: "c" });
		const verify = (generationId: string, statusCode: unknown) =>
			c.mcp({ method: "POST", path: "/mcp/credentials/instance/verification", body: { instanceUrl: A, generationId, statusCode } });

		const accepted = await verify(body.generationId, 200);
		expect(accepted.body).toEqual({
			success: true,
			schemaVersion: 3,
			instanceUrl: A,
			generationId: body.generationId,
			lastVerification: { result: "accepted", observedAt: expect.any(String), statusCode: 200 }
		});
		expectError(await verify(body.generationId, 403), 400, "verification_status_invalid");
		expectError(await verify(body.generationId, "200"), 400, "verification_status_invalid");
		expectError(await verify("other-gen", 200), 409, "stale_generation");
		const rejected = await verify(body.generationId, 401);
		expect(rejected.body.lastVerification.result).toBe("rejected");
		const tomb = await c.mcp({ path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` });
		expect(tomb.status).toBe(200);
		expect(tomb.body).toMatchObject({ generationId: body.generationId, sealed: expect.any(String) });
		expect(openSealed(c.mcpToken, tomb)).toEqual({ token: null, cookie: null });
		expectError(await verify(body.generationId, 200), 409, "stale_generation");
		expectError(
			await c.mcp({ method: "POST", path: "/mcp/credentials/instance/verification", body: { instanceUrl: A, statusCode: 200 } }),
			400,
			"verification_invalid"
		);
		expectError(
			await c.mcp({ method: "POST", path: "/mcp/credentials/instance/verification", body: { instanceUrl: B, generationId: "g", statusCode: 200 } }),
			404,
			"not_found"
		);
	});

	it("validates instance URLs and secrets with the frozen 400 codes", async () => {
		const c = await start();
		const { token } = await c.pair();
		const cases: [unknown, string][] = [
			[{}, "instance_url_required"],
			[{ instanceUrl: "not-a-url", token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: "ftp://acme.service-now.com", token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: "http://acme.service-now.com", token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: `${A}/some/path`, token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: `${A}/?q=1`, token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: "https://user:pw@acme.service-now.com", token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: `https://example${"a".repeat(300)}.com`, token: "t" }, "instance_url_invalid"],
			[{ instanceUrl: A }, "credentials_required"],
			[{ instanceUrl: A, token: "", cookie: "" }, "credentials_required"],
			[{ instanceUrl: A, token: 12345 }, "credentials_invalid"],
			[{ instanceUrl: A, token: "t", userName: 5 }, "credentials_invalid"]
		];
		for (const [body, code] of cases) expectError(await write(c, token, body), 400, code);
		const missing = await c.mcp({ path: "/mcp/credentials/instance" });
		expectError(missing, 400, "instance_url_required");
		expect(missing.body.error.message).toContain("query parameter");
		// http is allowed for localhost development instances, and hosts are lowercased.
		expect((await write(c, token, { instanceUrl: "http://localhost:8080", token: "t" })).body.instanceUrl).toBe("http://localhost:8080");
		expect((await write(c, token, { instanceUrl: "https://ACME.Service-Now.com", token: "t" })).body.instanceUrl).toBe(A);
	});

	it("never echoes secrets in error responses", async () => {
		const c = await start();
		const { token } = await c.pair();
		const res = await write(c, token, { instanceUrl: "bad", token: "SECRET-TOKEN", cookie: "SECRET-COOKIE" });
		expect(res.text).not.toMatch(/SECRET/);
	});
});

describe("pairing routes", () => {
	it("pairs an extension: code from start, proof-of-code complete with Origin, status flips to paired", async () => {
		const c = await start();
		const started = await c.mcp({ method: "POST", path: "/companion/pairing/start", body: { label: "Work Chrome" } });
		const group = "[0-9A-HJKMNP-TV-Z]{4}";
		expect(started.body).toEqual({ success: true, code: expect.stringMatching(new RegExp(`^${c.port}-${group}-${group}-${group}$`)), expiresAt: expect.any(String) });
		const code = started.body.code as string;
		expect((await c.mcp({ path: `/companion/pairing/status?code=${code}` })).body).toEqual({ success: true, state: "pending" });

		const completed = await completePairing(c.port, code);
		expect(completed.response.status).toBe(200);
		expect(completed.proven).toBe(true);
		expect(Object.keys(completed.response.body).sort()).toEqual(["contractVersion", "pairingId", "sealedToken", "success"]);
		expect(completed.token).toMatch(/^snmcp_ext_[A-Za-z0-9_-]{43}$/);
		expect(completed.response.text).not.toContain(completed.token);
		expect(completed.response.body.contractVersion).toBe(3);
		expect((await c.mcp({ path: `/companion/pairing/status?code=${code}` })).body.state).toBe("paired");

		// Pairings live in the encrypted store document, as auth keys only.
		const pairingId = completed.response.body.pairingId;
		expect(c.handle.store.listPairings()).toEqual({
			[pairingId]: { label: "Work Chrome", extensionOrigin: EXT_ORIGIN, authKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), pairedAt: expect.any(String), lastSeenAt: null }
		});
		expect(existsSync(c.paths.state)).toBe(false);
		expect(readFileSync(c.paths.store, "utf8")).not.toContain(pairingId);

		const status = await c.mcp({ path: "/companion/status" });
		expect(status.body).toEqual({
			success: true,
			serverTime: expect.any(String),
			keySource: "file",
			storeRecovered: false,
			instanceCount: 0,
			pairings: [{ id: pairingId, label: "Work Chrome", extensionOrigin: EXT_ORIGIN, pairedAt: expect.any(String), lastSeenAt: null }]
		});
		expect(status.text).not.toContain("authKey");
	});

	it("rejects completion without an extension Origin, and never accepts the plaintext code", async () => {
		const c = await start();
		const { body } = await c.mcp({ method: "POST", path: "/companion/pairing/start", body: {} });
		expectError((await completePairing(c.port, body.code, null)).response, 403, "origin_rejected");
		expectError((await completePairing(c.port, body.code, "https://evil.example")).response, 403, "origin_rejected");
		// The v2-style plaintext code is a malformed request (no proof).
		expectError(await rawRequest(c.port, { method: "POST", path: "/companion/pairing/complete", headers: { origin: EXT_ORIGIN }, body: { code: body.code } }), 400, "pairing_code_invalid");
		// Pairing bodies are tiny.
		expectError(await rawRequest(c.port, { method: "POST", path: "/companion/pairing/complete", headers: { origin: EXT_ORIGIN }, body: { pad: "x".repeat(5000) } }), 413, "payload_too_large");
		const lower = `${c.port}-${(body.code as string).split("-").slice(1).join("").toLowerCase()}`;
		expect((await completePairing(c.port, lower)).response.status).toBe(200);
	});

	it("maps wrong and expired codes to 400/429/410; junk from other local processes never burns the code", async () => {
		let now = Date.parse("2026-12-16T00:00:00.000Z");
		const c = await start({ now: () => new Date(now) });
		const complete = async (code: string) => (await completePairing(c.port, code)).response;
		expectError(await complete("47600-AAAA-AAAA-AAAA"), 400, "pairing_code_invalid");
		const first = await c.mcp({ method: "POST", path: "/companion/pairing/start", body: {} });
		const junk = (body: unknown) =>
			rawRequest(c.port, { method: "POST", path: "/companion/pairing/complete", headers: { origin: EXT_ORIGIN }, body });
		for (let i = 0; i < 20; i++) expectError(await junk({ clientNonce: "x", codeProof: "y" }), 400, "pairing_code_invalid");
		for (let i = 0; i < 5; i++) expectError(await complete(`${c.port}-AAAA-AAAA-AAAA`), 400, "pairing_code_invalid");
		for (let i = 0; i < 20; i++) expectError(await complete(`${c.port}-AAAA-AAAA-AAAA`), 429, "pairing_rate_limited");
		// The real code still pairs.
		expect((await c.mcp({ path: `/companion/pairing/status?code=${first.body.code}` })).body.state).toBe("pending");
		expect((await completePairing(c.port, first.body.code)).response.status).toBe(200);

		const { body } = await c.mcp({ method: "POST", path: "/companion/pairing/start", body: {} });
		expect((await c.mcp({ path: `/companion/pairing/status?code=${body.code}` })).body.state).toBe("pending");
		expectError(await c.mcp({ path: "/companion/pairing/status?code=nope" }), 400, "pairing_code_invalid");
		now += 5 * 60 * 1000 + 1;
		expectError(await complete(body.code), 410, "pairing_code_expired");
		expect((await c.mcp({ path: `/companion/pairing/status?code=${body.code}` })).body.state).toBe("expired");
	});

	it("concurrent completes with the right code yield exactly one pairing", async () => {
		const c = await start();
		const { body } = await c.mcp({ method: "POST", path: "/companion/pairing/start", body: {} });
		const results = await Promise.all(Array.from({ length: 8 }, () => completePairing(c.port, body.code)));
		const ok = results.filter((r) => r.response.status === 200);
		expect(ok).toHaveLength(1);
		expect(ok[0].token).toMatch(/^snmcp_ext_/);
		for (const r of results.filter((x) => x.response.status !== 200)) {
			expect(r.response.status).toBe(400);
			expect(r.token).toBeNull();
		}
		expect(c.handle.auth.count).toBe(1);
	});

	it("at five pairings, evicts the least recently used one instead of refusing", async () => {
		const c = await start();
		const pairings = [];
		for (let i = 0; i < 5; i++) pairings.push(await c.pair(EXT_ORIGIN, `p${i}`));
		// Touch every pairing but the third, so it is the least recently used.
		for (const [i, p] of pairings.entries()) {
			if (i !== 2) expect((await c.ext(p.token, { path: "/mcp/credentials/instances" })).status).toBe(200);
		}
		const sixth = await c.pair(EXT_ORIGIN, "p5");
		expect(c.handle.auth.count).toBe(5);
		expectError(await c.ext(pairings[2].token, { path: "/mcp/credentials/instances" }), 401, "unauthorized");
		for (const p of [...pairings.filter((_, i) => i !== 2), sixth]) {
			expect((await c.ext(p.token, { path: "/mcp/credentials/instances" })).status).toBe(200);
		}
	});

	it("unpairs: ext removes itself, mcp by id or all; removed tokens stop working", async () => {
		const c = await start();
		const one = await c.pair(EXT_ORIGIN);
		const two = await c.pair(OTHER_EXT_ORIGIN);
		const three = await c.pair(EXT_ORIGIN);
		expect((await c.ext(one.token, { method: "DELETE", path: "/companion/pairing" })).body).toEqual({ success: true, removed: 1 });
		expectError(await c.ext(one.token, { path: "/mcp/credentials/instances" }), 401, "unauthorized");
		expectError(await c.mcp({ method: "DELETE", path: "/companion/pairing" }), 400, "pairing_id_required");
		expect((await c.mcp({ method: "DELETE", path: `/companion/pairing?id=${two.pairingId}` })).body.removed).toBe(1);
		expect((await c.mcp({ method: "DELETE", path: "/companion/pairing?all=1" })).body.removed).toBe(1);
		expectError(await c.ext(three.token, { path: "/mcp/credentials/instances" }, OTHER_EXT_ORIGIN), 401, "unauthorized");
	});

	it("persists pairings in the encrypted store across a restart and records lastSeenAt on use", async () => {
		const home = makeTempHome();
		const first = await start({ home });
		const { token, pairingId } = await first.pair();
		await first.ext(token, { path: "/mcp/credentials/instances" });
		await first.close();
		const second = await start({ home });
		expect(second.handle.store.listPairings()[pairingId].lastSeenAt).toEqual(expect.any(String));
		const res = await signedRequest(second.port, pairingId, token, { path: "/mcp/credentials/instances", headers: { origin: EXT_ORIGIN } });
		expect(res.status).toBe(200);
		expect(res.proven).toBe(true);
	});

	it("drops a plaintext state.json from earlier builds", async () => {
		const home = makeTempHome();
		const { mkdirSync, writeFileSync } = await import("node:fs");
		mkdirSync(home.home, { recursive: true });
		writeFileSync(home.paths.state, JSON.stringify({ pairings: [{ id: "old", tokenSha256: "0".repeat(64), extensionOrigin: EXT_ORIGIN }] }));
		const c = await start({ home });
		expect(existsSync(home.paths.state)).toBe(false);
		expect(c.handle.auth.count).toBe(0);
	});
});

describe("lifecycle routes", () => {
	it("shuts down on POST /companion/shutdown (202) and stops answering", async () => {
		let shutDown = false;
		const c = await start({ onShutdown: () => (shutDown = true) });
		const res = await c.mcp({ method: "POST", path: "/companion/shutdown" });
		expect(res.status).toBe(202);
		expect(res.body).toEqual({ success: true });
		await c.handle.closed;
		await vi.waitFor(() => expect(shutDown).toBe(true));
		await expect(rawRequest(c.port, { path: "/health" })).rejects.toThrow();
		expect(existsSync(c.paths.endpoint)).toBe(false);
	});

	it("rotates the key without losing data, and resets only with confirmation", async () => {
		const c = await start();
		const { token } = await c.pair();
		await write(c, token, { instanceUrl: A, token: "t", cookie: null });
		const before = JSON.parse(readFileSync(c.paths.store, "utf8")).keyId;
		const rotated = await c.mcp({ method: "POST", path: "/companion/rotate-key" });
		expect(rotated.body).toEqual({ success: true, keyId: expect.stringMatching(/^[0-9a-f]{16}$/), keySource: "file" });
		expect(rotated.body.keyId).not.toBe(before);
		// An explicit target: "file" works here, "keychain" is off in tests, anything else is refused.
		const toFile = await c.mcp({ method: "POST", path: "/companion/rotate-key", body: { to: "file" } });
		expect(toFile.body).toMatchObject({ success: true, keySource: "file" });
		expectError(await c.mcp({ method: "POST", path: "/companion/rotate-key", body: { to: "keychain" } }), 409, "key_source_unavailable");
		expectError(await c.mcp({ method: "POST", path: "/companion/rotate-key", body: { to: "env-key" } }), 400, "invalid_key_source");
		expect(openSealed(c.mcpToken, await c.mcp({ path: `/mcp/credentials/instance?instanceUrl=${encodeURIComponent(A)}` })).token).toBe("t");

		expectError(await c.mcp({ method: "POST", path: "/companion/reset", body: {} }), 400, "confirmation_required");
		const reset = await c.mcp({ method: "POST", path: "/companion/reset", body: { confirm: true } });
		expect(reset.body).toEqual({ success: true, removedPairings: 1 });
		expect((await c.mcp({ path: "/mcp/credentials/instances" })).body.instances).toEqual([]);
		expectError(await c.ext(token, { path: "/mcp/credentials/instances" }), 401, "unauthorized");
	});

	it("refuses a second companion on the same port (the bind is the mutex)", async () => {
		const c = await start();
		const home = makeTempHome();
		await expect(start({ home, port: c.port })).rejects.toMatchObject({ code: "EADDRINUSE" });
	});
});
