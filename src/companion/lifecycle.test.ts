/**
 * Companion lifecycle: bind first (503 `starting` until ready), then the home
 * lock, then key/store/mcp.token. Ported from the review repros
 * (race-firstrun, race-key, race-twoports, keychain-missing, recovery):
 * every companion runs in this process on a temp home with file keys or an
 * in-memory keychain; nothing touches the real home or OS keychain.
 */
import { createServer, type Server } from "node:net";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startCompanionServer, type CompanionHandle, type CompanionServerOptions } from "./bootstrap.js";
import { KeyManager, KeyUnavailableError } from "./crypto.js";
import { createMemoryKeychain, type KeychainLoader } from "./keychain.js";
import { HomeLockedError } from "./lock.js";
import { runCompanionForeground } from "./run.js";
import { MCP_PRINCIPAL_ID } from "./protocol.js";
import { cleanupTempHomes, makeTempHome, rawRequest, signedRequest, startTestCompanion } from "../../tests/helpers/companionHarness.js";

const A = "https://acme.service-now.com";
type Home = ReturnType<typeof makeTempHome>;
const running: CompanionHandle[] = [];
const blockers: Server[] = [];

afterEach(async () => {
	for (const handle of running.splice(0)) await handle.close();
	for (const server of blockers.splice(0)) {
		for (const socket of (server as Server & { sockets?: Set<import("node:net").Socket> }).sockets ?? []) socket.destroy();
		await new Promise((r) => server.close(r));
	}
	cleanupTempHomes();
});

function options(home: Home, overrides: Partial<CompanionServerOptions> & { loadKeychain?: KeychainLoader } = {}): CompanionServerOptions {
	const env = { ...home.env, ...(overrides.env ?? {}) };
	return {
		port: 0,
		paths: home.paths,
		version: "1.0.0",
		managedBy: "manual",
		...overrides,
		env,
		keys: overrides.keys ?? new KeyManager({ env, keyFile: home.paths.keyFile, loadKeychain: overrides.loadKeychain ?? (async () => null) })
	};
}

async function start(home: Home, overrides: Partial<CompanionServerOptions> & { loadKeychain?: KeychainLoader } = {}) {
	const handle = await startCompanionServer(options(home, overrides));
	running.push(handle);
	return handle;
}

async function stop(handle: CompanionHandle) {
	await handle.close();
	running.splice(running.indexOf(handle), 1);
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	await new Promise((r) => server.close(r));
	return port;
}

/** A plain TCP listener that never answers HTTP: "another program". */
async function holdPort(port = 0): Promise<number> {
	const sockets = new Set<import("node:net").Socket>();
	const server = Object.assign(
		createServer((socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
		}),
		{ sockets }
	);
	await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
	blockers.push(server);
	return (server.address() as { port: number }).port;
}

const mcpToken = (home: Home) => readFileSync(home.paths.mcpToken, "utf8").trim();
const status = (port: number, home: Home) =>
	signedRequest(port, MCP_PRINCIPAL_ID, mcpToken(home), { path: "/companion/status" });

/** Every file in the home (logs excluded), with its contents. */
const snapshot = (home: Home) =>
	Object.fromEntries(
		readdirSync(home.home)
			.filter((n) => n !== "logs")
			.map((n) => [n, readFileSync(path.join(home.home, n), "utf8")])
	);

describe("startup order", () => {
	it("answers /health with state starting and every other route with 503 starting until the store is open", async () => {
		const home = makeTempHome();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		let boundPort = 0;
		const bound = new Promise<void>((r) => {
			void start(home, {
				afterBind: async (port) => {
					boundPort = port;
					r();
					await gate;
				}
			});
		});
		await bound;
		const health = await rawRequest(boundPort, { path: "/health" });
		expect(health.status).toBe(200);
		expect(health.body).toMatchObject({ service: "servicenow-mcp-companion", state: "starting" });
		const early = await rawRequest(boundPort, { path: "/companion/status" });
		expect(early.status).toBe(503);
		expect(early.body).toMatchObject({ success: false, error: { code: "starting" } });
		// Bound, but nothing written to the home yet.
		expect(snapshot(home)).toEqual({});
		release();
		for (let i = 0; i < 100 && (await rawRequest(boundPort, { path: "/health" })).body.state !== "ready"; i++) {
			await new Promise((r) => setTimeout(r, 10));
		}
		expect((await status(boundPort, home)).status).toBe(200);
	});

	it("fails a bind cleanly: no files in the home", async () => {
		const home = makeTempHome();
		const port = await holdPort();
		await expect(start(home, { port })).rejects.toMatchObject({ code: "EADDRINUSE" });
		expect(snapshot(home)).toEqual({});
	});
});

describe("two companions, one home", () => {
	it("on one port, racing on a fresh home: exactly one wins; mcp.token, store.key and the store stay consistent", async () => {
		for (let trial = 0; trial < 3; trial++) {
			const home = makeTempHome();
			const port = await freePort();
			const results = await Promise.allSettled([startCompanionServer(options(home, { port })), startCompanionServer(options(home, { port }))]);
			const won = results.filter((r): r is PromiseFulfilledResult<CompanionHandle> => r.status === "fulfilled");
			expect(won).toHaveLength(1);
			expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "EADDRINUSE" });
			const winner = won[0].value;
			running.push(winner);
			const response = await status(port, home);
			expect(response.status).toBe(200);
			expect(response.proven).toBe(true);
			await winner.store.setInstance(A, { token: "t", cookie: "c" });
			await stop(winner);

			const again = await start(home, { port });
			expect(again.store.status().storeRecovered).toBe(false);
			expect(again.store.getInstance(A)).toMatchObject({ token: "t", cookie: "c" });
			expect((await status(port, home)).status).toBe(200);
			await stop(again);
		}
	});

	it("on two ports, racing on a fresh home: exactly one wins, the loser releases its port, and nothing is lost on restart", async () => {
		for (let trial = 0; trial < 3; trial++) {
			const home = makeTempHome();
			const results = await Promise.allSettled([startCompanionServer(options(home)), startCompanionServer(options(home))]);
			const won = results.filter((r): r is PromiseFulfilledResult<CompanionHandle> => r.status === "fulfilled");
			expect(won).toHaveLength(1);
			const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
			expect(lost.reason).toBeInstanceOf(HomeLockedError);
			const winner = won[0].value;
			running.push(winner);
			expect((await status(winner.port, home)).status).toBe(200);
			await winner.store.setInstance(A, { token: "t", cookie: null });
			await stop(winner);
			const again = await start(home);
			expect(again.store.status().storeRecovered).toBe(false);
			expect(again.store.getInstance(A)).toMatchObject({ token: "t" });
			await stop(again);
		}
	});

	it("refuses a second companion on another port while the first runs, and leaves the first and endpoint.json alone", async () => {
		const home = makeTempHome();
		const first = await start(home);
		const port = await freePort();
		const error = await start(home, { port }).catch((e) => e);
		expect(error).toBeInstanceOf(HomeLockedError);
		expect(error.message).toContain(`127.0.0.1:${first.port}`);
		// The loser released its port.
		await holdPort(port);
		expect(JSON.parse(readFileSync(home.paths.endpoint, "utf8")).port).toBe(first.port);
		expect((await status(first.port, home)).status).toBe(200);
		await stop(first);
		expect(existsSync(home.paths.lock)).toBe(false);
		// Now the other port may take the home.
		const second = await start(home, { port: await freePort() });
		expect((await status(second.port, home)).status).toBe(200);
	});
});

describe("shutdown hands the home over only when it is safe", () => {
	it("finishes an in-flight write before a successor on the same port can open the store (no acknowledged write lost)", async () => {
		const home = makeTempHome();
		const port = await freePort();
		let gate: Promise<void> | null = null;
		let release!: () => void;
		let entered!: () => void;
		const persisting = new Promise<void>((r) => (entered = r));
		const a = await startTestCompanion({
			home,
			port,
			beforePersist: async () => {
				if (!gate) return;
				entered();
				await gate;
			}
		});
		const { token } = await a.pair();
		// A credential write that is mid-persist when the restart arrives.
		gate = new Promise<void>((r) => (release = r));
		const write = a.ext(token, { method: "POST", path: "/mcp/credentials/instance", body: { instanceUrl: A, token: "acked", cookie: null } });
		await persisting;
		const shutdown = await a.mcp({ method: "POST", path: "/companion/shutdown", body: { restart: true } });
		expect(shutdown.status).toBe(202);
		await new Promise((r) => setTimeout(r, 100));

		// Stopping: no new work, the port and the lock are still held.
		expect((await rawRequest(port, { path: "/health" })).body).toMatchObject({ state: "starting" });
		expect((await a.mcp({ path: "/companion/status" })).body).toMatchObject({ error: { code: "starting" } });
		expect(JSON.parse(readFileSync(home.paths.lock, "utf8")).port).toBe(port);
		await expect(startCompanionServer(options(home, { port }))).rejects.toMatchObject({ code: "EADDRINUSE" });

		// The write completes and is acknowledged; only then does the home change hands.
		release();
		expect((await write).status).toBe(200);
		await a.handle.closed;
		expect(existsSync(home.paths.lock)).toBe(false);
		const b = await start(home, { port });
		expect(b.store.getInstance(A)).toMatchObject({ token: "acked" });
		await b.store.setInstance("https://beta.service-now.com", { token: "b", cookie: null });
		await stop(b);
		const c = await start(home, { port });
		expect(c.store.getInstance(A)).toMatchObject({ token: "acked" });
		expect(c.store.getInstance("https://beta.service-now.com")).toMatchObject({ token: "b" });
	}, 30_000);
});

describe("key unavailable: refuse to start, store untouched", () => {
	const cases: { name: string; first: Partial<CompanionServerOptions> & { loadKeychain?: KeychainLoader }; second: Partial<CompanionServerOptions> & { loadKeychain?: KeychainLoader } }[] = (() => {
		const keychain = createMemoryKeychain();
		return [
			{
				name: "keychain module missing",
				first: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => keychain },
				second: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => null }
			},
			{
				name: "keychain disabled in this launcher",
				first: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => keychain },
				second: { env: { SNC_COMPANION_KEYCHAIN: "0" }, loadKeychain: async () => keychain }
			},
			{
				name: "passphrase missing in this launcher's env",
				first: { env: { SNC_COMPANION_PASSPHRASE: "correct horse" } },
				second: { env: {} }
			},
			{
				name: "passphrase typo",
				first: { env: { SNC_COMPANION_PASSPHRASE: "correct horse" } },
				second: { env: { SNC_COMPANION_PASSPHRASE: "correct hors" } }
			}
		];
	})();

	for (const scenario of cases) {
		it(scenario.name, async () => {
			const home = makeTempHome();
			const first = await start(home, scenario.first);
			await first.store.setInstance(A, { token: "t", cookie: "c" });
			await stop(first);
			const before = snapshot(home);
			const port = await freePort();
			const error = await start(home, { ...scenario.second, port }).catch((e) => e);
			expect(error).toBeInstanceOf(KeyUnavailableError);
			expect(snapshot(home)).toEqual(before);
			await holdPort(port); // released
			const back = await start(home, scenario.first);
			expect(back.store.getInstance(A)).toMatchObject({ token: "t", cookie: "c" });
		}, 30_000);
	}
});

describe("runCompanionForeground", () => {
	it("exits 1 and records why when the port is held by another program", async () => {
		const home = makeTempHome();
		const port = await holdPort();
		const code = await runCompanionForeground({ port, managedBy: "spawn", version: "1.0.0", env: home.env, handleSignals: false });
		expect(code).toBe(1);
		expect(JSON.parse(readFileSync(home.paths.startupError, "utf8"))).toMatchObject({ code: "port_in_use", message: expect.stringContaining(String(port)) });
	});

	it("exits 78 and records an actionable reason when the store key is unavailable, without touching the store", async () => {
		const home = makeTempHome();
		const first = await start(home, { env: { SNC_COMPANION_PASSPHRASE: "correct horse" } });
		await first.store.setInstance(A, { token: "t", cookie: null });
		await stop(first);
		const before = snapshot(home);
		const code = await runCompanionForeground({ port: await freePort(), managedBy: "spawn", version: "1.0.0", env: home.env, handleSignals: false });
		expect(code).toBe(78);
		const recorded = JSON.parse(readFileSync(home.paths.startupError, "utf8"));
		expect(recorded.code).toBe("key_unavailable");
		expect(recorded.message).toMatch(/SNC_COMPANION_PASSPHRASE is not set/);
		expect(recorded.message).toMatch(/move .*store\.enc/);
		const after = snapshot(home);
		delete after["startup-error.json"];
		expect(after).toEqual(before);

		// A service manager must not loop on it: 78 (systemd RestartPreventExitStatus,
		// the Windows launcher), and 0 under launchd, which cannot filter exit codes.
		const run = (platform: NodeJS.Platform) =>
			runCompanionForeground({ port: 0, managedBy: "service", version: "1.0.0", env: home.env, handleSignals: false, platform });
		expect(await run("linux")).toBe(78);
		expect(await run("win32")).toBe(78);
		expect(await run("darwin")).toBe(0);
		expect(JSON.parse(readFileSync(home.paths.startupError, "utf8")).message).toMatch(/companion install/);
	}, 30_000);

	it("does not record losing the home to a running companion as a startup failure", async () => {
		const home = makeTempHome();
		const first = await start(home);
		const code = await runCompanionForeground({ port: await freePort(), managedBy: "spawn", version: "1.0.0", env: home.env, handleSignals: false });
		expect(code).toBe(1);
		expect(existsSync(home.paths.startupError)).toBe(false);
		await stop(first);
	});

	it("clears the startup error on a good start and exits 0 after a shutdown", async () => {
		const home = makeTempHome();
		const port = await holdPort();
		await runCompanionForeground({ port, managedBy: "spawn", version: "1.0.0", env: home.env, handleSignals: false });
		expect(existsSync(home.paths.startupError)).toBe(true);
		const free = await freePort();
		const run = runCompanionForeground({ port: free, managedBy: "spawn", version: "1.0.0", env: home.env, handleSignals: false });
		for (let i = 0; i < 200 && (await rawRequest(free, { path: "/health" }).catch(() => null))?.body?.state !== "ready"; i++) {
			await new Promise((r) => setTimeout(r, 25));
		}
		expect(existsSync(home.paths.startupError)).toBe(false);
		const shutdown = await signedRequest(free, MCP_PRINCIPAL_ID, mcpToken(home), { method: "POST", path: "/companion/shutdown", body: {} });
		expect(shutdown.status).toBe(202);
		expect(await run).toBe(0);
	});

	it("exits 75 when a service-managed companion is asked to restart (and 0 for a spawned one)", async () => {
		for (const [managedBy, expected] of [
			["service", 75],
			["spawn", 0]
		] as const) {
			const home = makeTempHome();
			const port = await freePort();
			const run = runCompanionForeground({ port, managedBy, version: "1.0.0", env: home.env, handleSignals: false });
			for (let i = 0; i < 200 && (await rawRequest(port, { path: "/health" }).catch(() => null))?.body?.state !== "ready"; i++) {
				await new Promise((r) => setTimeout(r, 25));
			}
			const shutdown = await signedRequest(port, MCP_PRINCIPAL_ID, mcpToken(home), {
				method: "POST",
				path: "/companion/shutdown",
				body: { restart: true }
			});
			expect(shutdown.status).toBe(202);
			expect(await run).toBe(expected);
		}
	});
});
