/**
 * `companion` CLI commands against a real companion (temp home, ephemeral
 * port, file keys). install/uninstall are covered by service.test.ts with
 * fakes and are never run here.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetCompanionTransport } from "../auth/companionTransport.js";
import { EXT_ORIGIN, cleanupTempHomes, completePairing, startTestCompanion, type TestCompanion } from "../../tests/helpers/companionHarness.js";
import { runCli } from "./main.js";

const KEYS = ["SNC_COMPANION_URL", "SNC_COMPANION_HOME", "SNC_COMPANION_TOKEN", "SNC_COMPANION_AUTOSTART"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let c: TestCompanion;

function capture() {
	const out: string[] = [];
	const err: string[] = [];
	return { io: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) }, out, err };
}

async function cli(...args: string[]) {
	const io = capture();
	const code = await runCli(["companion", ...args], io.io);
	return { code, out: io.out.join("\n"), err: io.err.join("\n") };
}

beforeEach(async () => {
	c = await startTestCompanion();
	process.env.SNC_COMPANION_URL = c.handle.url;
	process.env.SNC_COMPANION_HOME = c.paths.home;
	process.env.SNC_COMPANION_AUTOSTART = "false";
	delete process.env.SNC_COMPANION_TOKEN;
	resetCompanionTransport();
});

afterEach(async () => {
	await c.close();
	cleanupTempHomes();
	for (const k of KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	resetCompanionTransport();
});

describe("companion CLI", () => {
	it("status shows the running companion, key source and pairings; --json is machine readable", async () => {
		const { pairingId } = await c.pair(EXT_ORIGIN, "Work Chrome");
		const text = await cli("status");
		expect(text.code).toBe(0);
		expect(text.out).toContain(`Companion: running at ${c.handle.url} (version 1.0.0, started by manual)`);
		expect(text.out).toContain("Key source: file");
		expect(text.out).toContain(`${pairingId}  Work Chrome  ${EXT_ORIGIN}`);

		const json = await cli("status", "--json");
		expect(JSON.parse(json.out)).toMatchObject({ running: true, url: c.handle.url, keySource: "file", instanceCount: 0, pairings: [{ id: pairingId }] });
	});

	it("list, forget, rotate-key, unpair and reset", async () => {
		const { token, pairingId } = await c.pair();
		await c.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl: "https://acme.service-now.com", token: "secret-token", userName: "alice" } });

		const list = await cli("list");
		expect(list.out).toContain("https://acme.service-now.com  user alice  credential stored");
		expect(list.out).not.toContain("secret-token");
		expect(JSON.parse((await cli("list", "--json")).out)).toHaveLength(1);

		expect((await cli("rotate-key")).out).toMatch(/new key \(file, key id [0-9a-f]{16}\)/);
		expect((await cli("forget", "https://ACME.service-now.com/")).out).toBe("Forgot https://acme.service-now.com.");
		expect((await cli("forget", "https://acme.service-now.com")).out).toBe("No stored credentials for https://acme.service-now.com.");
		expect((await cli("forget", "not a url")).code).toBe(1);

		expect((await cli("unpair", "--id", "nope")).code).toBe(1);
		expect((await cli("unpair", "--id", pairingId)).out).toBe("Removed 1 pairing.");
		await c.pair();
		expect((await cli("reset", "--yes")).out).toContain("and 1 pairing.");
	});

	it("pair prints the code, waits for the extension, then prints Paired", async () => {
		process.env.SNC_COMPANION_AUTOSTART = "true"; // the companion answers, so nothing is spawned
		const io = capture();
		const running = runCli(["companion", "pair", "--label", "cli"], io.io);
		let code: string | undefined;
		for (let i = 0; i < 50 && !code; i++) {
			await new Promise((r) => setTimeout(r, 50));
			code = io.out.find((l) => l.startsWith("Pairing code: "))?.slice("Pairing code: ".length);
		}
		expect(code).toMatch(new RegExp(`^${c.port}-`));
		expect(code).toMatch(/^\d+-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
		const completed = await completePairing(c.port, code!, EXT_ORIGIN);
		expect(completed.response.status).toBe(200);
		expect(completed.proven).toBe(true);
		expect(await running).toBe(0);
		expect(io.out.at(-1)).toBe("Paired");
	});

	it("stop shuts the companion down; status then reports it is not running", async () => {
		const stopped = await cli("stop");
		expect(stopped.code).toBe(0);
		expect(stopped.out).toContain("Companion stopped.");
		await c.handle.closed;
		const status = await cli("status");
		expect(status.code).toBe(1);
		expect(status.out).toContain("Companion: not running");
		expect((await cli("stop")).out).toContain("Companion is not running");
	});

	it("reports companion errors on stderr with exit 1", async () => {
		process.env.SNC_COMPANION_TOKEN = "snmcp_mcp_wrong-0123456789abcdefghijklmnopqrstuvwxyz";
		const result = await cli("rotate-key");
		expect(result.code).toBe(1);
		expect(result.err).toMatch(/rejected servicenow-mcp's signed request/);
	});
});
