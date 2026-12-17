/**
 * MCP side: find the companion, and start it when it is not running.
 *
 * Discovery order: SNC_COMPANION_URL > SNC_COMPANION_PORT (or the configured
 * port) > endpoint.json > DEFAULT_COMPANION_PORT. SNC_COMPANION_URL must be a
 * loopback http URL (parseCompanionUrl throws otherwise), so the MCP only
 * ever talks to this machine.
 *
 * ensureCompanion(): GET /health; when nothing answers and
 * SNC_COMPANION_AUTOSTART is not false, spawn
 *   process.execPath [execArgv] process.argv[1] companion start --foreground --managed-by spawn --port <p>
 * detached, stdio ignored, with a minimal environment (childEnv), and poll
 * /health for up to 20 s. There is never a second spawn while the first
 * child lives: one spawn per endpoint is in flight per process, a live
 * home-lock holder is waited for instead of competing with, and a failed
 * start (its reason read from startup-error.json) is not retried for 60 s.
 * Version skew: a spawn- or service-managed companion older than this MCP
 * (or on an older contract) is asked to restart, once per process. A spawned
 * one is respawned here; a service-managed one exits non-zero so its service
 * manager restarts it. The outcome is verified, never assumed.
 */
import { spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import {
	CONTRACT_VERSION,
	DEFAULT_COMPANION_PORT,
	SERVICE_NAME,
	type ManagedBy
} from "./constants.js";
import {
	HOLDER_WAIT_MS,
	SHUTDOWN_DRAIN_MS,
	pidAlive,
	probeCompanionPort,
	readStartupErrorSync,
	type HomeLockRecord,
	type PortProbe
} from "./lock.js";
import { parseCompanionUrl } from "../config/env.js";
import { companionPaths } from "./paths.js";

export interface DiscoveredEndpoint {
	baseUrl: string;
	port: number;
	source: "url" | "port" | "endpoint" | "default";
	/** Whether the companion may be spawned for this endpoint (127.0.0.1 / localhost only). */
	local: boolean;
}

export interface HealthInfo {
	service: string;
	version: string;
	contractVersion: number;
	managedBy: ManagedBy | null;
	/** "starting" while the companion is still opening its store (older companions omit it). */
	state?: "starting" | "ready";
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const validPort = (value: unknown): number | null => {
	const n =
		typeof value === "number"
			? value
			: typeof value === "string" && /^\d+$/.test(value.trim())
				? Number(value)
				: NaN;
	return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
};

/** Port recorded in endpoint.json by the running companion, if any. */
export function readEndpointPort(env: NodeJS.ProcessEnv = process.env): number | null {
	try {
		const parsed = JSON.parse(readFileSync(companionPaths(env).endpoint, "utf8")) as {
			port?: unknown;
		};
		return validPort(parsed?.port);
	} catch {
		return null;
	}
}

export function discoverCompanion(
	options: {
		env?: NodeJS.ProcessEnv;
		configPort?: string | number | null;
		endpointPort?: number | null;
	} = {}
): DiscoveredEndpoint {
	const env = options.env ?? process.env;
	const rawUrl = env.SNC_COMPANION_URL?.trim();
	if (rawUrl) {
		// Loopback http only; anything else throws (the companion holds sessions).
		const { baseUrl, port } = parseCompanionUrl(rawUrl);
		// The companion binds 127.0.0.1 only: never spawn for an [::1] URL.
		return { baseUrl, port, source: "url", local: !baseUrl.includes("[::1]") };
	}
	// configPort is SNC_COMPANION_PORT as the MCP config read it; the env is the fallback.
	const configured = validPort(options.configPort ?? null) ?? validPort(env.SNC_COMPANION_PORT);
	if (configured)
		return {
			baseUrl: `http://127.0.0.1:${configured}`,
			port: configured,
			source: "port",
			local: true
		};
	const endpointPort =
		options.endpointPort !== undefined ? options.endpointPort : readEndpointPort(env);
	if (endpointPort) {
		return {
			baseUrl: `http://127.0.0.1:${endpointPort}`,
			port: endpointPort,
			source: "endpoint",
			local: true
		};
	}
	return {
		baseUrl: `http://127.0.0.1:${DEFAULT_COMPANION_PORT}`,
		port: DEFAULT_COMPANION_PORT,
		source: "default",
		local: true
	};
}

export async function probeHealth(
	baseUrl: string,
	timeoutMs = 1500,
	fetchImpl: FetchLike = fetch
): Promise<HealthInfo | null> {
	try {
		const response = await fetchImpl(`${baseUrl}/health`, {
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) return null;
		const body = (await response.json()) as Partial<HealthInfo>;
		if (!body || typeof body.service !== "string" || typeof body.version !== "string")
			return null;
		return {
			service: body.service,
			version: body.version,
			contractVersion: Number(body.contractVersion),
			managedBy: (body.managedBy as ManagedBy | undefined) ?? null,
			...(body.state === "starting" || body.state === "ready" ? { state: body.state } : {})
		};
	} catch {
		return null;
	}
}

/** Numeric compare of `major.minor.patch` (pre-release tags sort before the release). */
export function compareVersions(a: string, b: string): number {
	const parse = (v: string) => {
		const [core, pre] = v.trim().replace(/^v/, "").split("-", 2);
		return { parts: core.split(".").map((p) => Number.parseInt(p, 10) || 0), pre: pre ?? null };
	};
	const left = parse(a);
	const right = parse(b);
	for (let i = 0; i < 3; i++) {
		const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
		if (diff !== 0) return diff < 0 ? -1 : 1;
	}
	if (left.pre === right.pre) return 0;
	if (left.pre === null) return 1;
	if (right.pre === null) return -1;
	return left.pre < right.pre ? -1 : 1;
}

export function autostartEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const flag = env.SNC_COMPANION_AUTOSTART?.trim().toLowerCase();
	return !(flag === "false" || flag === "0" || flag === "no" || flag === "off");
}

export interface ChildLike {
	unref(): void;
	pid?: number;
	on?(event: "error", listener: (error: Error) => void): unknown;
	on?(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
}

export type SpawnLike = (command: string, args: string[], options: SpawnOptions) => ChildLike;

export interface EnsureOptions {
	version: string;
	env?: NodeJS.ProcessEnv;
	configPort?: string | number | null;
	/** Force spawning even when SNC_COMPANION_AUTOSTART=false (the CLI `pair`/`start` path). */
	forceStart?: boolean;
	managedBy?: ManagedBy;
	/** Extra `companion start` flags for the child (e.g. --allow-host). */
	extraArgs?: string[];
	scriptPath?: string;
	execPath?: string;
	execArgv?: string[];
	platform?: NodeJS.Platform;
	spawnImpl?: SpawnLike;
	fetchImpl?: FetchLike;
	/**
	 * Ask the running companion to shut down for a version-skew restart
	 * (signed by the caller, body {"restart":true}). Resolves true only when
	 * the companion acknowledged with a verified proof. Without it no
	 * shutdown is ever sent.
	 */
	requestShutdown?: (options: { restart: boolean }) => Promise<boolean>;
	/** How long to wait for a spawned child to answer /health (default 20 s). */
	startTimeoutMs?: number;
	/** How long to wait for a service manager to bring a restarted companion back (default 45 s). */
	serviceRestartTimeoutMs?: number;
	pollIntervalMs?: number;
	sleep?: (ms: number) => Promise<void>;
	isAlive?: (pid: number) => boolean;
	/** Raw port check (connection refused vs listening), for the home-lock holder. */
	probePort?: PortProbe;
	/** How long to wait for a lock holder that has stopped listening to exit (default 5 s). */
	holderWaitMs?: number;
	/** How long to wait for a companion asked to restart to exit (default 10 s). */
	exitWaitMs?: number;
	now?: () => number;
}

export type EnsureResult =
	| {
			state: "running";
			endpoint: DiscoveredEndpoint;
			health: HealthInfo;
			spawned: boolean;
			restarted: boolean;
			/** Something the user should know (e.g. a version-skew restart that did not take). */
			warning?: string;
	  }
	| {
			state: "disabled" | "unreachable" | "failed";
			endpoint: DiscoveredEndpoint;
			reason: string;
	  };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Node flags worth passing to the child (loaders such as tsx), minus debugger flags. */
function childExecArgv(execArgv: string[]): string[] {
	return execArgv.filter((arg) => !/^--inspect|^--debug/.test(arg));
}

export function spawnArgs(options: {
	scriptPath: string;
	port: number;
	managedBy: ManagedBy;
	execArgv?: string[];
}): string[] {
	return [
		...childExecArgv(options.execArgv ?? []),
		options.scriptPath,
		"companion",
		"start",
		"--foreground",
		"--managed-by",
		options.managedBy,
		"--port",
		String(options.port)
	];
}

/** Variables a spawned companion keeps; everything else (NODE_OPTIONS, secrets) is dropped. */
const CHILD_ENV_NAMES = [
	"PATH",
	"PATHEXT",
	"HOME",
	"USER",
	"LOGNAME",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"LOCALAPPDATA",
	"APPDATA",
	"TMPDIR",
	"TEMP",
	"TMP",
	"SystemRoot",
	"SystemDrive",
	"windir",
	"ComSpec",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"DBUS_SESSION_BUS_ADDRESS",
	"XDG_RUNTIME_DIR",
	"LOG_LEVEL"
];
const CHILD_ENV_PREFIXES = ["SNC_COMPANION_", "XDG_"];

/**
 * The minimal environment for a spawned companion. On Windows names match
 * case-insensitively (process.env is case-insensitive there, a copy is not,
 * and PATH is usually spelled "Path"); the original spelling is kept.
 */
export function childEnv(
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
	const fold = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
	const names = new Set(CHILD_ENV_NAMES.map(fold));
	const prefixes = CHILD_ENV_PREFIXES.map(fold);
	const result: NodeJS.ProcessEnv = {};
	for (const [name, value] of Object.entries(env)) {
		if (value === undefined) continue;
		const key = fold(name);
		if (names.has(key) || prefixes.some((prefix) => key.startsWith(prefix)))
			result[name] = value;
	}
	return result;
}

async function waitFor<T>(
	check: () => Promise<T | null>,
	timeoutMs: number,
	intervalMs: number,
	sleep: (ms: number) => Promise<void>,
	stop: () => boolean = () => false
): Promise<T | null> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await check();
		if (value) return value;
		if (stop() || Date.now() >= deadline) return null;
		await sleep(intervalMs);
	}
}

/** One spawn attempt per endpoint at a time, per process. */
const inflight = new Map<string, Promise<EnsureResult>>();
/** A recent failed start, per endpoint: not retried for FAILURE_BACKOFF_MS. */
const recentFailure = new Map<string, { at: number; reason: string }>();
/** Version-skew restarts already attempted in this process (endpoint + target version). */
const skewAttempts = new Set<string>();
const FAILURE_BACKOFF_MS = 60_000;

/** Forget per-process spawn state (tests). */
export function resetSpawnState(): void {
	inflight.clear();
	recentFailure.clear();
	skewAttempts.clear();
}

function readLock(env: NodeJS.ProcessEnv): HomeLockRecord | null {
	try {
		const parsed = JSON.parse(readFileSync(companionPaths(env).lock, "utf8")) as HomeLockRecord;
		return Number.isInteger(parsed?.pid) && Number.isInteger(parsed?.port) ? parsed : null;
	} catch {
		return null;
	}
}

/** The pid of the companion serving `port` for this home (lock, else endpoint.json), if another process. */
function companionPid(env: NodeJS.ProcessEnv, port: number): number | null {
	const lock = readLock(env);
	if (lock?.port === port && lock.pid !== process.pid) return lock.pid;
	try {
		const endpoint = JSON.parse(readFileSync(companionPaths(env).endpoint, "utf8")) as {
			pid?: unknown;
			port?: unknown;
		};
		if (
			endpoint?.port === port &&
			Number.isInteger(endpoint.pid) &&
			endpoint.pid !== process.pid
		)
			return endpoint.pid as number;
	} catch {
		// no endpoint file
	}
	return null;
}

/**
 * Service-managed companions are restarted too: a shutdown with
 * {restart:true} makes them exit 75 and their service manager brings them back.
 */
export const RESTART_SERVICE_MANAGED = true;

function needsRestart(health: HealthInfo, version: string): boolean {
	const restartable =
		health.managedBy === "spawn" || (RESTART_SERVICE_MANAGED && health.managedBy === "service");
	if (!restartable) return false;
	if (health.contractVersion < CONTRACT_VERSION) return true;
	return (
		health.contractVersion === CONTRACT_VERSION && compareVersions(health.version, version) < 0
	);
}

/** Make sure a compatible companion answers; spawn one if allowed. */
export async function ensureCompanion(options: EnsureOptions): Promise<EnsureResult> {
	const env = options.env ?? process.env;
	const fetchImpl = options.fetchImpl ?? fetch;
	const sleep = options.sleep ?? defaultSleep;
	const now = options.now ?? Date.now;
	const isAlive = options.isAlive ?? pidAlive;
	const probePort = options.probePort ?? probeCompanionPort;
	const timeoutMs = options.startTimeoutMs ?? 20_000;
	const interval = options.pollIntervalMs ?? 150;
	const endpoint = discoverCompanion({ env, configPort: options.configPort });
	const allowed = options.forceStart || autostartEnabled(env);
	const probe = (ms: number) => probeHealth(endpoint.baseUrl, ms, fetchImpl);

	/** Wait for /health to answer and report ready. */
	const waitReady = (ms: number, stop?: () => boolean) =>
		waitFor(
			async () => {
				const h = await probe(1000);
				return h && h.state !== "starting" ? h : null;
			},
			ms,
			interval,
			sleep,
			stop
		);

	const failed = (reason: string): EnsureResult => ({ state: "failed", endpoint, reason });

	/** Spawn one child and wait for it; never spawns twice. */
	const spawnAndWait = async (): Promise<EnsureResult> => {
		const lock = readLock(env);
		if (lock && lock.pid !== process.pid && isAlive(lock.pid)) {
			if (lock.port === 0) {
				return failed(
					`The companion home is locked by a maintenance command (pid ${lock.pid}, e.g. "companion reset"); try again when it finishes`
				);
			}
			if (lock.port !== endpoint.port) {
				return failed(
					`Another companion for this companion home is running on port ${lock.port} (pid ${lock.pid}), not ${endpoint.port}. Set SNC_COMPANION_PORT=${lock.port} (or stop that companion).`
				);
			}
			if ((await probePort(endpoint.port)) !== "none") {
				// Listening: it is starting (or stopping); wait for it.
				const health = await waitReady(timeoutMs, () => !isAlive(lock.pid));
				if (health)
					return { state: "running", endpoint, health, spawned: false, restarted: false };
				if (isAlive(lock.pid)) {
					return failed(
						`The companion (pid ${lock.pid}) holds port ${endpoint.port} but has not answered for ${timeoutMs / 1000}s`
					);
				}
			} else {
				// Nothing listening but the holder is alive: a companion frees its port
				// only after releasing the lock, so this is a crash (pid reuse) or the
				// end of a shutdown. Give it a moment to exit; the child's own lock
				// check never takes the lock from a live holder.
				await waitFor(
					async () => {
						const current = readLock(env);
						return !current || current.nonce !== lock.nonce || !isAlive(lock.pid)
							? true
							: null;
					},
					options.holderWaitMs ?? HOLDER_WAIT_MS,
					interval,
					sleep
				);
			}
		}

		const scriptPath = options.scriptPath ?? process.argv[1];
		if (!scriptPath)
			return failed("Cannot locate the servicenow-mcp script to start the companion");
		const spawnedAt = now();
		let exited = false;
		let exitCode: number | null = null;
		let spawnError: Error | null = null;
		const child = (options.spawnImpl ?? (nodeSpawn as unknown as SpawnLike))(
			options.execPath ?? process.execPath,
			spawnArgs({
				scriptPath,
				port: endpoint.port,
				managedBy: options.managedBy ?? "spawn",
				execArgv: options.execArgv ?? process.execArgv
			}).concat(options.extraArgs ?? []),
			{
				detached: true,
				stdio: "ignore",
				windowsHide: true,
				env: childEnv(env, options.platform)
			}
		);
		// A failed exec (EACCES, EPERM, a sandbox) is an 'error' event: without a
		// listener it would crash the MCP.
		child.on?.("error", (error: Error) => {
			spawnError = error;
			exited = true;
		});
		child.on?.("exit", (code: number | null) => {
			exitCode = code;
			exited = true;
		});
		child.unref();

		const health = await waitReady(timeoutMs, () => exited);
		if (health) return { state: "running", endpoint, health, spawned: true, restarted: false };
		// The child may have lost the port race to another companion that is now up.
		const late = await probe(1000);
		if (late)
			return { state: "running", endpoint, health: late, spawned: false, restarted: false };

		const recorded = readStartupErrorSync(
			companionPaths(env).startupError,
			FAILURE_BACKOFF_MS,
			now
		);
		// Only this child's own failure (another starter's "home locked" is not ours).
		const ours =
			recorded &&
			(child.pid !== undefined
				? recorded.pid === child.pid
				: Date.parse(recorded.at) >= spawnedAt - 1000);
		if (recorded && ours) {
			return failed(`The companion could not start: ${recorded.message}`);
		}
		if (spawnError)
			return failed(`Could not run the companion: ${(spawnError as Error).message}`);
		if (exited)
			return failed(
				`The companion exited during startup${exitCode !== null ? ` (code ${exitCode})` : ""}; see the companion log`
			);
		return failed(
			`The companion did not start on port ${endpoint.port} within ${timeoutMs / 1000}s`
		);
	};

	/** Shared per-process spawn, with a back-off after a failure. */
	const sharedSpawn = (): Promise<EnsureResult> => {
		const key = endpoint.baseUrl;
		const existing = inflight.get(key);
		if (existing) return existing;
		const recent = recentFailure.get(key);
		if (recent && now() - recent.at < FAILURE_BACKOFF_MS)
			return Promise.resolve(failed(recent.reason));
		const run = spawnAndWait()
			.catch((error: unknown) => failed((error as Error)?.message ?? String(error)))
			.then((result) => {
				if (result.state === "failed")
					recentFailure.set(key, { at: now(), reason: result.reason });
				else recentFailure.delete(key);
				return result;
			})
			.finally(() => inflight.delete(key));
		inflight.set(key, run);
		return run;
	};

	let health = await probe(1500);
	if (health && health.service !== SERVICE_NAME) {
		return failed(`Port ${endpoint.port} is used by another service (${health.service})`);
	}
	if (health?.state === "starting") {
		// Starting (or stopping for a restart). If it stops answering it died or
		// went away: carry on as if nothing were running (spawn, or report why
		// the last start failed) instead of returning its stale health.
		let misses = 0;
		const ready = await waitFor(
			async () => {
				const h = await probe(1000);
				misses = h ? 0 : misses + 1;
				return h && h.state !== "starting" ? h : null;
			},
			timeoutMs,
			interval,
			sleep,
			() => misses >= 3
		);
		if (ready) health = ready;
		else if (misses < 3)
			return failed(
				`The companion on port ${endpoint.port} is still starting after ${timeoutMs / 1000}s`
			);
		else health = null;
	}
	if (health) {
		if (!needsRestart(health, options.version) || !allowed || !endpoint.local) {
			return { state: "running", endpoint, health, spawned: false, restarted: false };
		}
		return restartSkewed(health);
	}

	if (!allowed) {
		return { state: "disabled", endpoint, reason: "SNC_COMPANION_AUTOSTART is false" };
	}
	if (!endpoint.local) {
		return {
			state: "unreachable",
			endpoint,
			reason: `No companion answers at ${endpoint.baseUrl}`
		};
	}
	return sharedSpawn();

	async function restartSkewed(current: HealthInfo): Promise<EnsureResult> {
		const running = (warning?: string): EnsureResult => ({
			state: "running",
			endpoint,
			health: current,
			spawned: false,
			restarted: false,
			...(warning ? { warning } : {})
		});
		const attempt = `${endpoint.baseUrl} ${options.version}`;
		if (skewAttempts.has(attempt)) return running();
		skewAttempts.add(attempt);

		const service = current.managedBy === "service";
		if (!options.requestShutdown) return running();
		const oldPid = companionPid(env, endpoint.port);
		const accepted = await options.requestShutdown({ restart: true }).catch(() => false);
		if (!accepted) {
			return running(
				`The companion on port ${endpoint.port} runs version ${current.version}, older than ${options.version}, and refused the restart request.`
			);
		}
		// It lets in-flight requests finish, persists, releases the home, then frees the port.
		const down = await waitFor(
			async () => ((await probe(500)) ? null : true),
			SHUTDOWN_DRAIN_MS + 5000,
			interval,
			sleep
		);
		if (!down) {
			return running(
				`The companion on port ${endpoint.port} accepted a restart for an upgrade but is still running.`
			);
		}

		// Then let the old process exit before anything takes its place.
		if (oldPid !== null) {
			await waitFor(
				async () => (isAlive(oldPid) ? null : true),
				options.exitWaitMs ?? 10_000,
				interval,
				sleep
			);
		}

		let result: EnsureResult;
		if (service) {
			// The service manager restarts it (on whatever version it is installed with).
			const back = await waitReady(options.serviceRestartTimeoutMs ?? 45_000);
			result = back
				? { state: "running", endpoint, health: back, spawned: false, restarted: true }
				: failed(
						'The login service did not restart the companion after an upgrade request; run "servicenow-mcp companion restart"'
					);
		} else {
			result = await sharedSpawn();
			if (result.state === "running") result = { ...result, restarted: true };
		}
		if (result.state === "running" && needsRestart(result.health, options.version)) {
			result = {
				...result,
				warning: service
					? `The login service still runs servicenow-mcp ${result.health.version} (this MCP is ${options.version}). Run "servicenow-mcp companion install" to update it.`
					: `The companion restarted but still runs version ${result.health.version} (this MCP is ${options.version}).`
			};
		}
		return result;
	}
}
