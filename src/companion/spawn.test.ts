/**
 * Discovery precedence, autostart, the single spawn (no second spawn while a
 * child or a lock holder lives), the minimal child env and version skew, with
 * a mocked spawn and fetch (nothing is started).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	autostartEnabled,
	childEnv,
	compareVersions,
	discoverCompanion,
	ensureCompanion,
	readEndpointPort,
	RESTART_SERVICE_MANAGED,
	resetSpawnState,
	spawnArgs,
	type SpawnLike
} from "./spawn.js";

const health = (version: string, managedBy: string | null = "spawn", contractVersion = 3, service = "servicenow-mcp-companion") =>
	new Response(JSON.stringify({ service, version, contractVersion, managedBy }), { status: 200, headers: { "content-type": "application/json" } });

const refused = () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));

function homeWithEndpoint(port?: unknown) {
	const home = mkdtempSync(join(tmpdir(), "snc-spawn-"));
	if (port !== undefined) writeFileSync(join(home, "endpoint.json"), JSON.stringify({ port, pid: 1 }));
	return { SNC_COMPANION_HOME: home } as NodeJS.ProcessEnv;
}

describe("discoverCompanion", () => {
	it("prefers SNC_COMPANION_URL, then the port, then endpoint.json, then 47600", () => {
		const env = homeWithEndpoint(47611);
		expect(discoverCompanion({ env: { ...env, SNC_COMPANION_URL: "http://127.0.0.1:5000/x", SNC_COMPANION_PORT: "6000" } })).toEqual({
			baseUrl: "http://127.0.0.1:5000",
			port: 5000,
			source: "url",
			local: true
		});
		expect(discoverCompanion({ env: { ...env, SNC_COMPANION_PORT: "6000" } })).toMatchObject({ baseUrl: "http://127.0.0.1:6000", source: "port" });
		expect(discoverCompanion({ env: { ...env, SNC_COMPANION_PORT: "6000" }, configPort: "7000" })).toMatchObject({ port: 7000, source: "port" });
		expect(discoverCompanion({ env })).toMatchObject({ baseUrl: "http://127.0.0.1:47611", source: "endpoint" });
		expect(discoverCompanion({ env: homeWithEndpoint() })).toEqual({
			baseUrl: "http://127.0.0.1:47600",
			port: 47600,
			source: "default",
			local: true
		});
	});

	it("ignores invalid ports and refuses a non-loopback or non-http SNC_COMPANION_URL", () => {
		expect(discoverCompanion({ env: { ...homeWithEndpoint("nope"), SNC_COMPANION_PORT: "99999" } }).source).toBe("default");
		for (const url of ["ftp://x", "https://companion.internal", "http://10.0.0.5:47600", "https://127.0.0.1:47600", "http://u:p@127.0.0.1:1"]) {
			expect(() => discoverCompanion({ env: { ...homeWithEndpoint(), SNC_COMPANION_URL: url } })).toThrow(/SNC_COMPANION_URL/);
		}
		expect(discoverCompanion({ env: { ...homeWithEndpoint(), SNC_COMPANION_URL: "http://localhost:5000" } })).toMatchObject({ port: 5000, local: true });
		expect(discoverCompanion({ env: { ...homeWithEndpoint(), SNC_COMPANION_URL: "http://[::1]:5000" } })).toMatchObject({ port: 5000, local: false });
		expect(readEndpointPort(homeWithEndpoint(0))).toBeNull();
	});
});

describe("helpers", () => {
	it("compares versions numerically", () => {
		expect(compareVersions("1.0.0", "1.0.1")).toBe(-1);
		expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
		expect(compareVersions("v2.0.0", "2.0.0")).toBe(0);
		expect(compareVersions("2.0.0-beta.1", "2.0.0")).toBe(-1);
	});

	it("reads SNC_COMPANION_AUTOSTART", () => {
		expect(autostartEnabled({})).toBe(true);
		for (const off of ["false", "0", "no", "OFF"]) expect(autostartEnabled({ SNC_COMPANION_AUTOSTART: off })).toBe(false);
	});

	it("builds the foreground spawn command without debugger flags", () => {
		expect(spawnArgs({ scriptPath: "/x/dist/index.js", port: 47600, managedBy: "spawn", execArgv: ["--inspect=9229", "--import", "tsx"] })).toEqual([
			"--import",
			"tsx",
			"/x/dist/index.js",
			"companion",
			"start",
			"--foreground",
			"--managed-by",
			"spawn",
			"--port",
			"47600"
		]);
	});
});

describe("childEnv", () => {
	it("keeps only what a companion needs (no NODE_OPTIONS, no ServiceNow secrets)", () => {
		const env = childEnv(
			{
				PATH: "/bin",
				HOME: "/h",
				NODE_OPTIONS: "--require=./payload.cjs",
				SNC_PASSWORD: "hunter2",
				SNC_MCP_HTTP_AUTH_TOKEN: "t",
				SNC_COMPANION_HOME: "/c",
				SNC_COMPANION_PASSPHRASE: "p",
				XDG_DATA_HOME: "/x",
				XDG_RUNTIME_DIR: "/run/user/1",
				DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
				LOG_LEVEL: "debug",
				LANG: "en_US.UTF-8"
			},
			"linux"
		);
		expect(env).toEqual({
			PATH: "/bin",
			HOME: "/h",
			SNC_COMPANION_HOME: "/c",
			SNC_COMPANION_PASSPHRASE: "p",
			XDG_DATA_HOME: "/x",
			XDG_RUNTIME_DIR: "/run/user/1",
			DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
			LOG_LEVEL: "debug",
			LANG: "en_US.UTF-8"
		});
	});

	it("matches names case-insensitively on Windows and keeps their spelling", () => {
		expect(childEnv({ Path: "C:\\bin", PATHEXT: ".EXE;.CMD", ComSpec: "cmd.exe", SystemRoot: "C:\\Windows", Node_Options: "x" }, "win32")).toEqual({
			Path: "C:\\bin",
			PATHEXT: ".EXE;.CMD",
			ComSpec: "cmd.exe",
			SystemRoot: "C:\\Windows"
		});
		expect(childEnv({ Path: "C:\\bin" }, "linux")).toEqual({});
	});
});

describe("ensureCompanion", () => {
	beforeEach(() => resetSpawnState());

	const base = (env: NodeJS.ProcessEnv) => ({
		version: "1.0.0",
		env,
		scriptPath: "/x/dist/index.js",
		execPath: "/usr/bin/node",
		execArgv: [],
		sleep: async () => undefined,
		startTimeoutMs: 50,
		serviceRestartTimeoutMs: 50,
		pollIntervalMs: 1,
		platform: "linux" as const
	});

	/** A fake child process whose exit can be triggered. */
	function fakeChild() {
		return Object.assign(new EventEmitter(), { unref: vi.fn(), pid: 4242 });
	}

	it("does nothing when a compatible companion answers", async () => {
		const spawnImpl = vi.fn<SpawnLike>();
		const fetchImpl = vi.fn(async () => health("1.0.0", "manual"));
		const result = await ensureCompanion({ ...base(homeWithEndpoint()), spawnImpl, fetchImpl });
		expect(result).toMatchObject({ state: "running", spawned: false, restarted: false });
		expect(spawnImpl).not.toHaveBeenCalled();
	});

	it("reports disabled without spawning when autostart is off, unless forced", async () => {
		const env = { ...homeWithEndpoint(), SNC_COMPANION_AUTOSTART: "false" };
		const spawnImpl = vi.fn<SpawnLike>(() => fakeChild());
		expect(await ensureCompanion({ ...base(env), spawnImpl, fetchImpl: vi.fn(refused) })).toMatchObject({ state: "disabled" });
		expect(spawnImpl).not.toHaveBeenCalled();

		let up = false;
		spawnImpl.mockImplementation(() => ((up = true), fakeChild()));
		const fetchImpl = vi.fn(async () => (up ? health("1.0.0") : refused()));
		expect(await ensureCompanion({ ...base(env), forceStart: true, spawnImpl, fetchImpl })).toMatchObject({ state: "running", spawned: true });
	});

	it("spawns once, detached with stdio ignored and a minimal env, and waits for /health", async () => {
		const env = { ...homeWithEndpoint(), NODE_OPTIONS: "--require=x", SNC_PASSWORD: "p" };
		let polls = 0;
		const child = fakeChild();
		const spawnImpl = vi.fn<SpawnLike>(() => child);
		// Answers only after many polls: a slow start is waited for, not respawned.
		const fetchImpl = vi.fn(async () => (spawnImpl.mock.calls.length > 0 && ++polls > 20 ? health("1.0.0") : refused()));
		const result = await ensureCompanion({ ...base(env), startTimeoutMs: 5000, spawnImpl, fetchImpl });
		expect(result).toMatchObject({ state: "running", spawned: true });
		expect(spawnImpl).toHaveBeenCalledTimes(1);
		const [command, args, options] = spawnImpl.mock.calls[0];
		expect(command).toBe("/usr/bin/node");
		expect(args).toEqual(["/x/dist/index.js", "companion", "start", "--foreground", "--managed-by", "spawn", "--port", "47600"]);
		expect(options).toMatchObject({ detached: true, stdio: "ignore", windowsHide: true });
		expect(options.env).toEqual({ SNC_COMPANION_HOME: env.SNC_COMPANION_HOME });
		expect(child.unref).toHaveBeenCalled();
	});

	it("waits for a companion that reports state 'starting' instead of treating it as ready", async () => {
		let polls = 0;
		const fetchImpl = vi.fn(async () =>
			new Response(JSON.stringify({ service: "servicenow-mcp-companion", version: "1.0.0", contractVersion: 3, managedBy: "spawn", state: ++polls > 3 ? "ready" : "starting" }))
		);
		const spawnImpl = vi.fn<SpawnLike>();
		const result = await ensureCompanion({ ...base(homeWithEndpoint()), startTimeoutMs: 5000, spawnImpl, fetchImpl });
		expect(result).toMatchObject({ state: "running", spawned: false, health: { state: "ready" } });
		expect(spawnImpl).not.toHaveBeenCalled();
	});

	it("fails after one attempt and does not respawn for a while", async () => {
		const spawnImpl = vi.fn<SpawnLike>(() => fakeChild());
		const options = { ...base(homeWithEndpoint()), spawnImpl, fetchImpl: vi.fn(refused) };
		expect(await ensureCompanion(options)).toMatchObject({ state: "failed" });
		expect(await ensureCompanion(options)).toMatchObject({ state: "failed" });
		expect(spawnImpl).toHaveBeenCalledTimes(1);
	});

	it("shares one spawn between concurrent callers", async () => {
		let up = false;
		const spawnImpl = vi.fn<SpawnLike>(() => (setTimeout(() => (up = true), 20), fakeChild()));
		const fetchImpl = vi.fn(async () => (up ? health("1.0.0") : refused()));
		const options = { ...base(homeWithEndpoint()), startTimeoutMs: 5000, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), spawnImpl, fetchImpl };
		const results = await Promise.all([ensureCompanion(options), ensureCompanion(options), ensureCompanion(options)]);
		expect(results.every((r) => r.state === "running")).toBe(true);
		expect(spawnImpl).toHaveBeenCalledTimes(1);
	});

	it("stops waiting when the child exits, and reports the reason it recorded", async () => {
		const env = homeWithEndpoint();
		const child = fakeChild();
		const spawnImpl = vi.fn<SpawnLike>(() => {
			writeFileSync(
				join(env.SNC_COMPANION_HOME!, "startup-error.json"),
				JSON.stringify({ pid: 4242, at: new Date().toISOString(), code: "key_unavailable", message: "SNC_COMPANION_PASSPHRASE is not set" })
			);
			queueMicrotask(() => child.emit("exit", 1, null));
			return child;
		});
		const started = Date.now();
		const result = await ensureCompanion({ ...base(env), startTimeoutMs: 10_000, spawnImpl, fetchImpl: vi.fn(refused) });
		expect(result).toMatchObject({ state: "failed", reason: expect.stringContaining("SNC_COMPANION_PASSPHRASE is not set") });
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("ignores a startup error recorded by another process (e.g. a starter that lost the home lock)", async () => {
		const env = homeWithEndpoint();
		const child = fakeChild();
		const spawnImpl = vi.fn<SpawnLike>(() => {
			writeFileSync(
				join(env.SNC_COMPANION_HOME!, "startup-error.json"),
				JSON.stringify({ pid: 777, at: new Date().toISOString(), code: "start_failed", message: "someone else's failure" })
			);
			queueMicrotask(() => child.emit("exit", 1, null));
			return child;
		});
		const result = await ensureCompanion({ ...base(env), startTimeoutMs: 10_000, spawnImpl, fetchImpl: vi.fn(refused) });
		expect(result).toMatchObject({ state: "failed", reason: expect.stringContaining("exited during startup (code 1)") });
		expect(result.state === "failed" && result.reason).not.toContain("someone else");
	});

	it("does not report a companion that died while starting as running: it spawns and reports why", async () => {
		const env = homeWithEndpoint();
		let polls = 0;
		const starting = () =>
			new Response(JSON.stringify({ service: "servicenow-mcp-companion", version: "1.0.0", contractVersion: 3, managedBy: "service", state: "starting" }));
		// Answers "starting" twice, then is gone (a fatal key error).
		const fetchImpl = vi.fn(async () => (++polls <= 2 ? starting() : refused()));
		const child = fakeChild();
		const spawnImpl = vi.fn<SpawnLike>(() => {
			writeFileSync(
				join(env.SNC_COMPANION_HOME!, "startup-error.json"),
				JSON.stringify({ pid: 4242, at: new Date().toISOString(), code: "key_unavailable", message: "SNC_COMPANION_PASSPHRASE is not set" })
			);
			queueMicrotask(() => child.emit("exit", 78, null));
			return child;
		});
		const result = await ensureCompanion({ ...base(env), startTimeoutMs: 5000, spawnImpl, fetchImpl });
		expect(result).toMatchObject({ state: "failed", reason: expect.stringContaining("SNC_COMPANION_PASSPHRASE is not set") });
		expect(spawnImpl).toHaveBeenCalledTimes(1);

		// Still answering "starting" at the deadline: failed, not running.
		resetSpawnState();
		expect(await ensureCompanion({ ...base(env), startTimeoutMs: 30, fetchImpl: vi.fn(async () => starting()), spawnImpl })).toMatchObject({
			state: "failed",
			reason: expect.stringContaining("still starting")
		});
	});

	it("survives a child that fails to exec (error event) and reports failed", async () => {
		const spawnImpl = vi.fn<SpawnLike>(() => {
			const child = fakeChild();
			queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn EACCES"), { code: "EACCES" })));
			return child;
		});
		const result = await ensureCompanion({ ...base(homeWithEndpoint()), startTimeoutMs: 10_000, spawnImpl, fetchImpl: vi.fn(refused) });
		expect(result).toMatchObject({ state: "failed", reason: expect.stringContaining("EACCES") });
	});

	it("never spawns while a live companion holds the home lock", async () => {
		const env = homeWithEndpoint();
		const lockFile = join(env.SNC_COMPANION_HOME!, "companion.lock");
		const spawnImpl = vi.fn<SpawnLike>(() => fakeChild());
		const isAlive = (pid: number) => pid === 999_999;

		// On another port: refuse and name it.
		writeFileSync(lockFile, JSON.stringify({ pid: 999_999, port: 47611, startedAt: "x", nonce: "n" }));
		expect(await ensureCompanion({ ...base(env), isAlive, spawnImpl, fetchImpl: vi.fn(refused) })).toMatchObject({
			state: "failed",
			reason: expect.stringContaining("port 47611")
		});

		// Held by a maintenance command (port 0): refuse, never spawn.
		resetSpawnState();
		writeFileSync(lockFile, JSON.stringify({ pid: 999_999, port: 0, startedAt: "x", nonce: "n" }));
		expect(await ensureCompanion({ ...base(env), isAlive, spawnImpl, fetchImpl: vi.fn(refused) })).toMatchObject({
			state: "failed",
			reason: expect.stringContaining("maintenance")
		});
		expect(spawnImpl).not.toHaveBeenCalled();

		// On our port and listening (starting): wait for it, never spawn.
		resetSpawnState();
		writeFileSync(lockFile, JSON.stringify({ pid: 999_999, port: 47600, startedAt: "x", nonce: "n" }));
		let polls = 0;
		const fetchImpl = vi.fn(async () => (++polls > 5 ? health("1.0.0") : refused()));
		expect(
			await ensureCompanion({ ...base(env), startTimeoutMs: 5000, isAlive, probePort: async () => "timeout", spawnImpl, fetchImpl })
		).toMatchObject({ state: "running", spawned: false });
		expect(spawnImpl).not.toHaveBeenCalled();

		// On our port but nothing listening: a holder finishing its shutdown. The
		// spawn waits for that pid to exit first.
		resetSpawnState();
		let up = false;
		let holderAlive = true;
		setTimeout(() => (holderAlive = false), 200);
		spawnImpl.mockImplementation(() => {
			expect(holderAlive).toBe(false);
			up = true;
			return fakeChild();
		});
		expect(
			await ensureCompanion({
				...base(env),
				isAlive: (pid) => pid === 999_999 && holderAlive,
				probePort: async () => "none",
				spawnImpl,
				sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
				fetchImpl: vi.fn(async () => (up ? health("1.0.0") : refused()))
			})
		).toMatchObject({ state: "running", spawned: true });

		// Still alive after the bounded wait (a reused pid): spawn anyway; the
		// child's own lock check decides.
		resetSpawnState();
		up = false;
		spawnImpl.mockImplementation(() => ((up = true), fakeChild()));
		expect(
			await ensureCompanion({
				...base(env),
				isAlive,
				probePort: async () => "none",
				holderWaitMs: 50,
				spawnImpl,
				fetchImpl: vi.fn(async () => (up ? health("1.0.0") : refused()))
			})
		).toMatchObject({ state: "running", spawned: true });
	});

	it("never spawns for an SNC_COMPANION_URL it cannot bind ([::1]), and refuses a remote one", async () => {
		const spawnImpl = vi.fn<SpawnLike>();
		const env = { ...homeWithEndpoint(), SNC_COMPANION_URL: "http://[::1]:47600" };
		expect(await ensureCompanion({ ...base(env), spawnImpl, fetchImpl: vi.fn(refused) })).toMatchObject({ state: "unreachable" });
		await expect(ensureCompanion({ ...base({ ...env, SNC_COMPANION_URL: "https://companion.internal" }), spawnImpl })).rejects.toThrow(/loopback/);
		expect(spawnImpl).not.toHaveBeenCalled();
	});

	it("refuses a port held by another service", async () => {
		const fetchImpl = vi.fn(async () => health("9.9.9", null, 3, "something-else"));
		expect(await ensureCompanion({ ...base(homeWithEndpoint()), fetchImpl })).toMatchObject({ state: "failed" });
	});

	it("restarts an older spawn-managed companion (newer version or older contract) and verifies it", async () => {
		for (const [oldVersion, oldContract] of [
			["0.9.0", 3],
			["1.0.0", 2]
		] as const) {
			resetSpawnState();
			let version: string = oldVersion;
			let contract: number = oldContract;
			let down = false;
			const fetchImpl = vi.fn(async () => (down ? refused() : health(version, "spawn", contract)));
			const requestShutdown = vi.fn(async (options: { restart: boolean }) => (expect(options).toEqual({ restart: true }), (down = true)));
			const spawnImpl = vi.fn<SpawnLike>(() => ((down = false), (version = "1.0.0"), (contract = 3), fakeChild()));
			const result = await ensureCompanion({ ...base(homeWithEndpoint()), fetchImpl, spawnImpl, requestShutdown });
			expect(requestShutdown).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ state: "running", restarted: true, health: { version: "1.0.0", contractVersion: 3 } });
			expect(result).not.toHaveProperty("warning");
		}
	});

	it("waits for the old companion's process to exit before spawning its successor", async () => {
		const env = homeWithEndpoint();
		writeFileSync(
			join(env.SNC_COMPANION_HOME!, "companion.lock"),
			JSON.stringify({ pid: 999_999, port: 47600, startedAt: new Date().toISOString(), nonce: "old" })
		);
		let version = "0.9.0";
		let down = false;
		let oldAlive = true;
		const fetchImpl = vi.fn(async () => (down ? refused() : health(version, "spawn")));
		// The listener goes away first; the process exits a little later (it is still flushing).
		const requestShutdown = vi.fn(async () => {
			setTimeout(() => (down = true), 20);
			setTimeout(() => (oldAlive = false), 250);
			return true;
		});
		const spawnImpl = vi.fn<SpawnLike>(() => {
			expect(oldAlive).toBe(false);
			down = false;
			version = "1.0.0";
			return fakeChild();
		});
		const result = await ensureCompanion({
			...base(env),
			startTimeoutMs: 5000,
			sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
			isAlive: (pid) => pid === 999_999 && oldAlive,
			probePort: async () => "none",
			fetchImpl,
			spawnImpl,
			requestShutdown
		});
		expect(result).toMatchObject({ state: "running", restarted: true, health: { version: "1.0.0" } });
		expect(spawnImpl).toHaveBeenCalledTimes(1);
	});

	it("never shuts down without the signed hook, and reports a refused shutdown without spawning", async () => {
		const spawnImpl = vi.fn<SpawnLike>();
		const fetchImpl = vi.fn(async () => health("0.9.0", "spawn"));
		expect(await ensureCompanion({ ...base(homeWithEndpoint()), fetchImpl, spawnImpl })).toMatchObject({ state: "running", restarted: false });
		expect(fetchImpl.mock.calls.every(([url]) => String(url).endsWith("/health"))).toBe(true);
		resetSpawnState();
		const shutdown = vi.fn(async () => false);
		const result = await ensureCompanion({
			...base(homeWithEndpoint()),
			fetchImpl: vi.fn(async () => health("0.9.0", "spawn")),
			spawnImpl,
			requestShutdown: shutdown
		});
		expect(shutdown).toHaveBeenCalledWith({ restart: true });
		expect(result).toMatchObject({ state: "running", restarted: false, warning: expect.stringContaining("refused") });
		expect(spawnImpl).not.toHaveBeenCalled();
		// Not retried again in this process.
		await ensureCompanion({ ...base(homeWithEndpoint()), fetchImpl: vi.fn(async () => health("0.9.0", "spawn")), spawnImpl, requestShutdown: shutdown });
		expect(shutdown).toHaveBeenCalledTimes(1);
	});

	it.skipIf(!RESTART_SERVICE_MANAGED)("lets the service manager restart a service-managed companion, and warns when it comes back old", async () => {
		let phase: "old" | "down" | "back" = "old";
		const fetchImpl = vi.fn(async () => (phase === "down" ? (setTimeout(() => (phase = "back"), 5), refused()) : health("0.9.0", "service")));
		const spawnImpl = vi.fn<SpawnLike>();
		const shutdown = vi.fn(async () => ((phase = "down"), true));
		const result = await ensureCompanion({
			...base(homeWithEndpoint()),
			sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
			serviceRestartTimeoutMs: 5000,
			fetchImpl,
			spawnImpl,
			requestShutdown: shutdown
		});
		expect(spawnImpl).not.toHaveBeenCalled();
		expect(result).toMatchObject({ state: "running", restarted: true, warning: expect.stringContaining("companion install") });
	});

	it("leaves manual, newer, or newer-contract companions alone", async () => {
		for (const response of [health("0.9.0", "manual"), health("2.0.0", "spawn"), health("0.9.0", "spawn", 4)]) {
			const spawnImpl = vi.fn<SpawnLike>();
			const shutdown = vi.fn(async () => true);
			const result = await ensureCompanion({
				...base(homeWithEndpoint()),
				fetchImpl: vi.fn(async () => response.clone()),
				spawnImpl,
				requestShutdown: shutdown
			});
			expect(result).toMatchObject({ state: "running", restarted: false });
			expect(spawnImpl).not.toHaveBeenCalled();
			expect(shutdown).not.toHaveBeenCalled();
		}
	});
});
