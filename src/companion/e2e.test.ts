/**
 * End to end: a real companion on an ephemeral 127.0.0.1 port with a temporary
 * home and file keys, a fake extension paired over HTTP (Origin
 * chrome-extension://...) by proof of the code, and the real MCP client
 * (discovery, HMAC-signed requests from mcp.token, proven and sealed
 * responses, 401 reload) listing, reading, verifying and tombstoning.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	deleteStoredInstance,
	listStoredInstances,
	readInstanceSecret,
	recordCredentialVerification
} from "../auth/credentialStoreClient.js";
import { getCompanionStatus, getPairingState, registerCaptureIntent, startPairing } from "../auth/companionClient.js";
import { companionFetch, resetCompanionTransport } from "../auth/companionTransport.js";
import {
	EXT_ORIGIN,
	cleanupTempHomes,
	completePairing,
	makeTempHome,
	startTestCompanion,
	type TestCompanion
} from "../../tests/helpers/companionHarness.js";

const A = "https://acme.service-now.com";
const B = "https://beta.service-now.com";
const saved = { ...process.env };
let companion: TestCompanion | null = null;

function pointClientAt(c: TestCompanion) {
	process.env.SNC_COMPANION_URL = c.handle.url;
	process.env.SNC_COMPANION_HOME = c.paths.home;
	delete process.env.SNC_COMPANION_TOKEN; // exercise the mcp.token file path
	resetCompanionTransport();
}

beforeEach(() => resetCompanionTransport());
afterEach(async () => {
	await companion?.close();
	companion = null;
	for (const key of ["SNC_COMPANION_URL", "SNC_COMPANION_HOME", "SNC_COMPANION_TOKEN"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	resetCompanionTransport();
});
afterAll(() => cleanupTempHomes());

describe("companion end to end", () => {
	it("pairs, captures two instances, and serves the MCP client through the encrypted store", async () => {
		companion = await startTestCompanion();
		pointClientAt(companion);

		// Pairing as the CLI does it, completed by a fake extension.
		const started = await startPairing("e2e");
		expect(await getPairingState(started.code)).toBe("pending");
		expect(started.code).toMatch(/^\d+-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
		const completed = await completePairing(companion.port, started.code, EXT_ORIGIN);
		expect(completed.response.status).toBe(200);
		expect(completed.proven).toBe(true);
		expect(JSON.stringify(completed.response.body)).not.toContain(completed.token); // sealed, never plaintext
		expect(await getPairingState(started.code)).toBe("paired");
		const extToken = completed.token;

		// Before opening a login tab the MCP announces the capture; the extension sees it.
		await registerCaptureIntent(`${A}/login.do`);
		const intents = await companion.ext(extToken, { method: "GET", path: "/companion/capture-intents" });
		expect(intents.body.intents).toEqual([{ instanceUrl: A, expiresAt: expect.any(String) }]);

		// The extension captures two instances.
		for (const [instanceUrl, token, cookie, userName] of [
			[A, "token-a-secret", "glide_session_store=a-secret", "alice"],
			[B, "token-b-secret", null, undefined]
		] as const) {
			const res = await companion.ext(extToken, { method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl, token, cookie, userName } });
			expect(res.status).toBe(200);
		}
		// The write for A consumed its intent.
		expect((await companion.ext(extToken, { method: "GET", path: "/companion/capture-intents" })).body.intents).toEqual([]);

		// Secrets are encrypted at rest.
		const disk = readFileSync(companion.paths.store, "utf8");
		expect(JSON.parse(disk)).toMatchObject({ format: "servicenow-mcp-store", alg: "A256GCM", keySource: "file" });
		for (const secret of ["token-a-secret", "a-secret", "token-b-secret", "alice", "acme"]) expect(disk).not.toContain(secret);

		// The MCP client lists without secrets, including userName.
		const listed = await listStoredInstances();
		expect(listed).toEqual([
			{ instanceUrl: A, credentialPresent: true, lastVerification: null, lastCapturedAt: expect.any(String), userName: "alice" },
			{ instanceUrl: B, credentialPresent: true, lastVerification: null, lastCapturedAt: expect.any(String), userName: null }
		]);

		const a = await readInstanceSecret(A);
		expect(a).toMatchObject({ state: "present", entry: { token: "token-a-secret", cookie: "glide_session_store=a-secret" } });
		const b = await readInstanceSecret(`${B}/`);
		expect(b).toMatchObject({ state: "present", entry: { token: "token-b-secret", cookie: null } });
		expect((await readInstanceSecret("https://gamma.service-now.com")).state).toBe("missing");

		// Verification evidence, then a 401 tombstone.
		const generationId = a.entry!.generationId;
		expect(await recordCredentialVerification(A, generationId, 200)).toMatchObject({
			kind: "recorded",
			update: { lastVerification: { result: "accepted", statusCode: 200 } }
		});
		expect(await recordCredentialVerification(A, "not-the-generation", 200)).toEqual({ kind: "stale_generation" });
		await recordCredentialVerification(A, generationId, 401);
		expect(await readInstanceSecret(A)).toMatchObject({ state: "tombstone", entry: { token: null, cookie: null } });
		expect((await listStoredInstances())[0]).toMatchObject({ instanceUrl: A, credentialPresent: false, lastVerification: { result: "rejected" } });

		// The extension recaptures: a new generation.
		await companion.ext(extToken, { method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl: A, token: "token-a2", cookie: null } });
		const recaptured = await readInstanceSecret(A);
		expect(recaptured.state).toBe("present");
		expect(recaptured.entry!.generationId).not.toBe(generationId);

		expect(await deleteStoredInstance(B)).toBe(true);
		expect(await deleteStoredInstance(B)).toBe(false);
		expect((await getCompanionStatus()).instanceCount).toBe(1);

		// Data survives a restart (same home, same key file).
		await companion.close();
		const home = { home: companion.paths.home, paths: companion.paths, env: { SNC_COMPANION_HOME: companion.paths.home, SNC_COMPANION_KEYCHAIN: "0" } };
		companion = await startTestCompanion({ home });
		pointClientAt(companion);
		expect((await readInstanceSecret(A)).entry?.token).toBe("token-a2");
	});

	it("re-reads mcp.token once after a 401", async () => {
		const home = makeTempHome();
		companion = await startTestCompanion({ home });
		pointClientAt(companion);
		expect((await companionFetch("/companion/status")).status).toBe(200); // caches the token

		// The token changes behind the client's back (reset / a new home).
		await companion.close();
		writeFileSync(home.paths.mcpToken, "snmcp_mcp_rotated_rotated_rotated_rotated_rotated0\n", { mode: 0o600 });
		companion = await startTestCompanion({ home });
		process.env.SNC_COMPANION_URL = companion.handle.url;
		expect(companion.mcpToken).toBe("snmcp_mcp_rotated_rotated_rotated_rotated_rotated0");
		expect((await companionFetch("/companion/status")).status).toBe(200);
	});

	it("reports an unauthorized client with a stable error when the token is wrong", async () => {
		companion = await startTestCompanion();
		pointClientAt(companion);
		process.env.SNC_COMPANION_TOKEN = "snmcp_mcp_wrong-0123456789abcdefghijklmnopqrstuvwxyz";
		await expect(listStoredInstances()).rejects.toMatchObject({ code: "unauthorized" });
	});
});
