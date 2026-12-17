/**
 * CLI behaviour with no companion running: the recorded startup failure in
 * status, the offline reset, and --port beating SNC_COMPANION_URL. Temp home;
 * no command that can spawn a companion (start, restart, pair) is run.
 */
import { createServer } from "node:net";
import { existsSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetCompanionTransport } from "../auth/companionTransport.js";
import { cleanupTempHomes, makeTempHome } from "../../tests/helpers/companionHarness.js";
import { runCompanionCommand } from "./companion.js";
import { runCli } from "./main.js";

const KEYS = ["SNC_COMPANION_URL", "SNC_COMPANION_PORT", "SNC_COMPANION_HOME", "SNC_COMPANION_TOKEN", "SNC_COMPANION_AUTOSTART", "SNC_COMPANION_KEYCHAIN"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let home: ReturnType<typeof makeTempHome>;

async function unusedPort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	await new Promise((r) => server.close(r));
	return port;
}

async function cli(...args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runCli(["companion", ...args], { out: (l) => void out.push(l), err: (l) => void err.push(l) });
	return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeEach(async () => {
	home = makeTempHome();
	process.env.SNC_COMPANION_HOME = home.home;
	process.env.SNC_COMPANION_KEYCHAIN = "0";
	process.env.SNC_COMPANION_AUTOSTART = "false";
	process.env.SNC_COMPANION_URL = `http://127.0.0.1:${await unusedPort()}`;
	delete process.env.SNC_COMPANION_PORT;
	delete process.env.SNC_COMPANION_TOKEN;
	resetCompanionTransport();
});

afterEach(() => {
	cleanupTempHomes();
	for (const k of KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	resetCompanionTransport();
});

describe("companion CLI with no companion running", () => {
	it("status shows why the last start failed", async () => {
		writeFileSync(
			home.paths.startupError,
			JSON.stringify({ pid: 1, at: new Date().toISOString(), code: "key_unavailable", message: "SNC_COMPANION_PASSPHRASE is not set\u001b[31m" })
		);
		const status = await cli("status");
		expect(status.code).toBe(1);
		expect(status.out).toContain("Last start failed");
		expect(status.out).toContain("SNC_COMPANION_PASSPHRASE is not set");
		expect(status.out).not.toContain("\u001b");
	});

	it("reset --yes deletes the store files directly", async () => {
		writeFileSync(home.paths.store, "{}");
		writeFileSync(home.paths.keyFile, "{}");
		const reset = await cli("reset", "--yes");
		expect(reset.code).toBe(0);
		expect(reset.out).toContain("deleted the credential store");
		expect(existsSync(home.paths.store)).toBe(false);
		expect(existsSync(home.paths.keyFile)).toBe(false);
	});

	it("--port overrides SNC_COMPANION_URL", async () => {
		// Called directly (status takes no --port on the command line) so nothing is spawned.
		const port = await unusedPort();
		const out: string[] = [];
		const code = await runCompanionCommand(
			{ kind: "companion", command: "status", foreground: false, port, allowHosts: [], json: true, all: false, yes: false },
			{ out: (l) => void out.push(l), err: () => undefined }
		);
		expect(code).toBe(1);
		expect(JSON.parse(out.join("\n"))).toMatchObject({ running: false, url: `http://127.0.0.1:${port}` });
	});
});
