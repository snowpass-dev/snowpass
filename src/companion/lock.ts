/**
 * The home lock: at most one companion per companion home, whatever its port.
 *
 * The companion binds its port first (the port is the mutex between
 * companions on the same port) and only then takes `<home>/companion.lock`,
 * created with O_EXCL and holding {pid, port, startedAt, nonce}. The lock
 * guards the "two ports, one home" case: two writers of one store.
 *
 * A lock whose holder process is alive is never taken over:
 *   - a lock this process holds (by nonce) is live (tests run several
 *     companions in one process, so "pid === self" proves nothing);
 *   - a dead pid is stale (EPERM from kill(pid, 0) counts as alive), and so is
 *     a reused pid: one whose process started after the lock was written
 *     (start time from ps on macOS/Linux);
 *   - a live holder with port 0 (offline reset, which listens nowhere) is live;
 *   - a live holder of the port this process has just bound is shutting down
 *     (a companion releases its lock before it frees its port): it is waited
 *     for, up to a few seconds, and is live if it is still there;
 *   - any other live holder whose start time is known is live;
 *   - when the start time is unknown (Windows), the holder's port is probed
 *     to tell a reused pid apart: nothing listening, or not a companion →
 *     stale; a companion answering (or a probe that times out) → live.
 * A stale lock is taken over by renaming it aside, checking the renamed file
 * is the one inspected (else restoring it without clobbering), then
 * creating a fresh one with O_EXCL.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fsp, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { SERVICE_NAME } from "./constants.js";
import { atomicWrite, readFileIfExists, writeFileExclusive } from "./fsutil.js";

export interface HomeLockRecord {
	pid: number;
	port: number;
	startedAt: string;
	nonce: string;
}

export class HomeLockedError extends Error {
	readonly code = "home_locked";
	constructor(
		readonly holder: HomeLockRecord,
		home: string
	) {
		super(
			`Another companion (pid ${holder.pid}) is already running for ${home} on 127.0.0.1:${holder.port}. Use that one, or stop it first ("servicenow-mcp companion stop").`
		);
		this.name = "HomeLockedError";
	}
}

export interface HomeLock {
	readonly record: HomeLockRecord;
	readonly file: string;
	/** Remove the lock if it is still ours. Idempotent. */
	release(): Promise<void>;
}

/** Nonces of the locks this process holds or is creating, by lock file. */
const held = new Map<string, Set<string>>();
const isHeld = (file: string, nonce: string) => held.get(file)?.has(nonce) ?? false;
function hold(file: string, nonce: string): void {
	const set = held.get(file) ?? new Set<string>();
	set.add(nonce);
	held.set(file, set);
}
function unhold(file: string, nonce: string): void {
	const set = held.get(file);
	set?.delete(nonce);
	if (set?.size === 0) held.delete(file);
}

export type PortProbe = (port: number) => Promise<"companion" | "other" | "none" | "timeout">;

export interface AcquireOptions {
	/** The port this companion has already bound. */
	port: number;
	/** Home directory, for messages. */
	home: string;
	isAlive?: (pid: number) => boolean;
	probe?: PortProbe;
	now?: () => Date;
	/** When a process started (ms since epoch), or null if unknown. */
	startTime?: (pid: number) => Promise<number | null>;
	/** How long to wait for a live holder of our port to finish its shutdown (default 5 s). */
	holderWaitMs?: number;
}

/** How long to wait for a live holder of our port to finish shutting down. */
export const HOLDER_WAIT_MS = 5_000;

/** How long a stopping companion waits for in-flight requests before cutting them (bootstrap). */
export const SHUTDOWN_DRAIN_MS = 5_000;

export function pidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * When a process started, from `ps -o lstart=` (macOS, Linux); null when it
 * is unknown (Windows, no such process, ps missing). Never throws.
 */
export const processStartTime = (pid: number): Promise<number | null> =>
	new Promise((resolve) => {
		if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 0)
			return resolve(null);
		execFile(
			"ps",
			["-o", "lstart=", "-p", String(pid)],
			{ env: { ...process.env, LC_ALL: "C" }, timeout: 1500 },
			(error, stdout) => {
				const at = error ? NaN : Date.parse(String(stdout).trim());
				resolve(Number.isFinite(at) ? at : null);
			}
		);
	});

/**
 * Whether the live pid is the process that wrote the lock: "holder" (started
 * before the lock was written), "reused" (started after), or "unknown".
 */
async function pidIdentity(
	record: HomeLockRecord,
	options: AcquireOptions
): Promise<"holder" | "reused" | "unknown"> {
	const lockedAt = Date.parse(record.startedAt);
	if (!Number.isFinite(lockedAt)) return "unknown";
	const started = await (options.startTime ?? processStartTime)(record.pid);
	if (started === null) return "unknown";
	// ps reports whole seconds: allow for the truncation.
	return started > lockedAt + 1000 ? "reused" : "holder";
}

/** GET /health on 127.0.0.1:<port>; never throws. */
export const probeCompanionPort: PortProbe = (port) =>
	new Promise((resolve) => {
		const req = httpRequest(
			{
				host: "127.0.0.1",
				port,
				path: "/health",
				method: "GET",
				headers: { host: `127.0.0.1:${port}` },
				timeout: 1500
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (c: Buffer) => chunks.push(c));
				res.on("end", () => {
					try {
						const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
						resolve(body?.service === SERVICE_NAME ? "companion" : "other");
					} catch {
						resolve("other");
					}
				});
				res.on("error", () => resolve("other"));
			}
		);
		req.on("timeout", () => {
			req.destroy();
			resolve("timeout");
		});
		req.on("error", (error: NodeJS.ErrnoException) =>
			resolve(error.code === "ECONNREFUSED" ? "none" : "other")
		);
		req.end();
	});

function parseRecord(raw: string | null): HomeLockRecord | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as HomeLockRecord;
		if (
			Number.isInteger(v?.pid) &&
			Number.isInteger(v?.port) &&
			typeof v.nonce === "string" &&
			typeof v.startedAt === "string"
		)
			return v;
	} catch {
		// fall through
	}
	return null;
}

async function isLive(record: HomeLockRecord, file: string, options: AcquireOptions) {
	if (isHeld(file, record.nonce)) return true;
	if (record.pid === process.pid) return false; // our pid, but not a lock we hold
	const alive = options.isAlive ?? pidAlive;
	if (!alive(record.pid)) return false;
	const identity = await pidIdentity(record, options);
	if (identity === "reused") return false;
	// Port 0: a maintenance holder (offline reset) that listens nowhere; its pid decides.
	if (record.port === 0) return true;
	if (record.port === options.port) {
		// We hold its port, so it is past closing its listener — which a companion
		// does only after releasing this lock. It is finishing a shutdown (or is
		// stuck): wait for it to exit or let go, and never take the lock from it.
		const deadline = Date.now() + (options.holderWaitMs ?? HOLDER_WAIT_MS);
		while (Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 100));
			if (!alive(record.pid)) return false;
			const current = parseRecord(await readFileIfExists(file).catch(() => null));
			if (current?.nonce !== record.nonce) return false; // released or replaced: re-read
		}
		return true;
	}
	// The holder itself, alive: live, whatever its port answers.
	if (identity === "holder") return true;
	// Start time unknown (Windows, no ps): a holder binds before locking and
	// frees its port only after unlocking, so nothing (or something else)
	// on its port means the pid was reused.
	const seen = await (options.probe ?? probeCompanionPort)(record.port);
	return seen === "companion" || seen === "timeout";
}

/** Take `<home>/companion.lock`, or throw HomeLockedError naming the live holder. */
export async function acquireHomeLock(file: string, options: AcquireOptions): Promise<HomeLock> {
	const now = options.now ?? (() => new Date());
	const record: HomeLockRecord = {
		pid: process.pid,
		port: options.port,
		startedAt: now().toISOString(),
		nonce: randomBytes(12).toString("hex")
	};
	const serialized = JSON.stringify(record);
	for (let attempt = 0; attempt < 20; attempt++) {
		// Registered before the file exists, so a concurrent acquirer in this
		// process that reads our record never mistakes it for a stale one.
		hold(file, record.nonce);
		let created = false;
		try {
			created = await writeFileExclusive(file, serialized);
		} finally {
			if (!created) unhold(file, record.nonce);
		}
		if (created) {
			let released = false;
			return {
				record,
				file,
				async release() {
					if (released) return;
					released = true;
					unhold(file, record.nonce);
					const current = parseRecord(await readFileIfExists(file).catch(() => null));
					if (current?.nonce === record.nonce)
						await fsp.unlink(file).catch(() => undefined);
				}
			};
		}
		const raw = await readFileIfExists(file);
		if (raw === null) continue; // released meanwhile
		const existing = parseRecord(raw);
		if (!existing) {
			// Created but not written yet (O_EXCL then write), or garbage. Give a
			// writer a moment; an old unparsable lock is stale.
			const stat = await fsp.stat(file).catch(() => null);
			if (stat && Date.now() - stat.mtimeMs < 2000) {
				await new Promise((r) => setTimeout(r, 50));
				continue;
			}
		} else if (await isLive(existing, file, options)) {
			throw new HomeLockedError(existing, options.home);
		}
		// Stale: move it aside, and make sure what we moved is what we judged.
		const aside = `${file}.stale-${record.nonce}-${attempt}`;
		try {
			await fsp.rename(file, aside);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		const moved = await readFileIfExists(aside).catch(() => null);
		if (moved !== raw) {
			// Someone replaced it between our read and rename: put theirs back.
			await fsp.link(aside, file).catch(() => undefined);
		}
		await fsp.unlink(aside).catch(() => undefined);
	}
	throw new Error(`Could not take the companion lock ${file}`);
}

/**
 * Why the last companion start for this home failed, for the MCP that
 * spawned it with stdio ignored. Written on a fatal startup error, removed
 * on a successful start.
 */
export interface StartupErrorRecord {
	pid: number;
	at: string;
	code: string;
	message: string;
}

export async function writeStartupError(
	file: string,
	error: { code: string; message: string },
	now: () => Date = () => new Date()
): Promise<void> {
	const record: StartupErrorRecord = {
		pid: process.pid,
		at: now().toISOString(),
		code: error.code,
		message: error.message
	};
	await atomicWrite(file, JSON.stringify(record, null, 2)).catch(() => undefined);
}

export async function clearStartupError(file: string): Promise<void> {
	await fsp.unlink(file).catch(() => undefined);
}

/** The recorded startup failure, when it is younger than `maxAgeMs`. */
export function readStartupErrorSync(
	file: string,
	maxAgeMs: number,
	now: () => number = Date.now
): StartupErrorRecord | null {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as StartupErrorRecord;
		const at = Date.parse(parsed?.at);
		if (typeof parsed?.message !== "string" || !Number.isFinite(at)) return null;
		return now() - at <= maxAgeMs ? parsed : null;
	} catch {
		return null;
	}
}
