/**
 * The home lock (one companion per home), the startup-error record, and the
 * owner-only home checks. Temp directories only.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UnsafeHomeError, ensureSafeHome, writeFileExclusive } from "./fsutil.js";
import {
	HomeLockedError,
	acquireHomeLock,
	clearStartupError,
	processStartTime,
	readStartupErrorSync,
	writeStartupError,
	type HomeLock
} from "./lock.js";
import { cleanupTempHomes, makeTempHome } from "../../tests/helpers/companionHarness.js";

const held: HomeLock[] = [];
afterEach(async () => {
	for (const lock of held.splice(0)) await lock.release();
	cleanupTempHomes();
});

async function take(file: string, options: Parameters<typeof acquireHomeLock>[1]) {
	const lock = await acquireHomeLock(file, options);
	held.push(lock);
	return lock;
}

const lockOf = () => {
	const { home, paths } = makeTempHome();
	return { home, file: paths.lock };
};

/** Fake holders: pid 999_999 with no known start time (never "reused"). */
const unknownStart = { startTime: async () => null };

const plant = (file: string, record: Record<string, unknown>) =>
	writeFileSync(file, JSON.stringify({ startedAt: "2026-01-01T00:00:00.000Z", nonce: "old", ...record }));

describe("home lock", () => {
	it("is exclusive within one process, records pid and port, and is released", async () => {
		const { home, file } = lockOf();
		const lock = await take(file, { port: 47600, home });
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ pid: process.pid, port: 47600, nonce: lock.record.nonce });
		const error = await acquireHomeLock(file, { port: 47601, home }).catch((e) => e);
		expect(error).toBeInstanceOf(HomeLockedError);
		expect(error.message).toMatch(/127\.0\.0\.1:47600/);
		await lock.release();
		expect(existsSync(file)).toBe(false);
		await take(file, { port: 47601, home });
	});

	it("lets exactly one of two concurrent acquirers win", async () => {
		const { home, file } = lockOf();
		const results = await Promise.allSettled([acquireHomeLock(file, { port: 1, home }), acquireHomeLock(file, { port: 2, home })]);
		const won = results.filter((r) => r.status === "fulfilled");
		expect(won).toHaveLength(1);
		held.push((won[0] as PromiseFulfilledResult<HomeLock>).value);
		expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(HomeLockedError);
	});

	it("refuses a live holder on another port that answers or hangs", async () => {
		const { home, file } = lockOf();
		for (const seen of ["companion", "timeout"] as const) {
			plant(file, { pid: 999_999, port: 47611 });
			await expect(acquireHomeLock(file, { port: 47600, home, ...unknownStart, isAlive: () => true, probe: async () => seen })).rejects.toBeInstanceOf(HomeLockedError);
		}
	});

	it("treats a live port-0 holder (offline reset) as live, and a dead one as stale", async () => {
		const { home, file } = lockOf();
		plant(file, { pid: 999_999, port: 0 });
		await expect(acquireHomeLock(file, { port: 47600, home, ...unknownStart, isAlive: () => true, probe: async () => "none" })).rejects.toBeInstanceOf(HomeLockedError);
		await take(file, { port: 47600, home, isAlive: () => false });
	});

	it("never takes the lock from a live holder of our own port (a companion finishing its shutdown)", async () => {
		const { home, file } = lockOf();
		// Still there after the wait: refused, and the lock is untouched.
		plant(file, { pid: 999_999, port: 47600, nonce: "draining" });
		const started = Date.now();
		await expect(acquireHomeLock(file, { port: 47600, home, ...unknownStart, isAlive: () => true, holderWaitMs: 300 })).rejects.toBeInstanceOf(HomeLockedError);
		expect(Date.now() - started).toBeGreaterThanOrEqual(250);
		expect(JSON.parse(readFileSync(file, "utf8")).nonce).toBe("draining");

		// It exits during the wait: taken over.
		let alive = true;
		setTimeout(() => (alive = false), 150);
		const lock = await acquireHomeLock(file, { port: 47600, home, ...unknownStart, isAlive: () => alive, holderWaitMs: 5000 });
		expect(alive).toBe(false);
		await lock.release();

		// It releases the lock during the wait (still alive): taken.
		plant(file, { pid: 999_999, port: 47600, nonce: "releasing" });
		setTimeout(() => rmSync(file, { force: true }), 150);
		await take(file, { port: 47600, home, ...unknownStart, isAlive: () => true, holderWaitMs: 5000 });
	});

	it("treats a reused pid (a process started after the lock was written) as stale", async () => {
		const { home, file } = lockOf();
		const after = async () => Date.parse("2026-01-01T00:00:00.000Z") + 60_000;
		for (const port of [47600, 0]) {
			plant(file, { pid: 999_999, port });
			const lock = await acquireHomeLock(file, { port: 47600, home, isAlive: () => true, startTime: after, holderWaitMs: 5000 });
			expect(JSON.parse(readFileSync(file, "utf8")).nonce).toBe(lock.record.nonce);
			await lock.release();
		}
		// Started before the lock was written: the real holder.
		plant(file, { pid: 999_999, port: 0 });
		const before = async () => Date.parse("2025-12-31T23:59:00.000Z");
		await expect(acquireHomeLock(file, { port: 47600, home, isAlive: () => true, startTime: before })).rejects.toBeInstanceOf(HomeLockedError);
		// The real holder on another port is live even if its port does not answer (never stolen).
		plant(file, { pid: 999_999, port: 47611 });
		for (const seen of ["none", "other"] as const) {
			await expect(acquireHomeLock(file, { port: 47600, home, isAlive: () => true, startTime: before, probe: async () => seen })).rejects.toBeInstanceOf(HomeLockedError);
		}
	});

	it.skipIf(process.platform === "win32")("reads a process start time with ps", async () => {
		const at = await processStartTime(process.pid);
		expect(at).not.toBeNull();
		expect(at!).toBeLessThanOrEqual(Date.now());
		expect(Date.now() - at!).toBeLessThan(24 * 3600_000);
	});

	it("takes over stale locks: dead pid, unknown start time with nothing or another program on its port, our pid but not ours, garbage", async () => {
		const { home, file } = lockOf();
		const cases: [Record<string, unknown> | string, Partial<Parameters<typeof acquireHomeLock>[1]>][] = [
			[{ pid: 999_999, port: 47611 }, { isAlive: () => false }],
			[{ pid: 999_999, port: 47611 }, { ...unknownStart, isAlive: () => true, probe: async () => "none" }],
			[{ pid: 999_999, port: 47611 }, { ...unknownStart, isAlive: () => true, probe: async () => "other" }],
			[{ pid: process.pid, port: 47611 }, { probe: async () => "companion" }]
		];
		for (const [record, options] of cases) {
			if (typeof record === "string") writeFileSync(file, record);
			else plant(file, record);
			const lock = await acquireHomeLock(file, { port: 47600, home, ...options });
			expect(JSON.parse(readFileSync(file, "utf8")).nonce).toBe(lock.record.nonce);
			await lock.release();
		}
		// An unparsable lock older than a moment is stale too.
		writeFileSync(file, "{garbage");
		const old = new Date(Date.now() - 60_000);
		const { utimesSync } = await import("node:fs");
		utimesSync(file, old, old);
		await take(file, { port: 47600, home });
	});

	it("releases only its own lock", async () => {
		const { home, file } = lockOf();
		const lock = await acquireHomeLock(file, { port: 47600, home });
		plant(file, { pid: 999_999, port: 47611, nonce: "someone-else" });
		await lock.release();
		expect(JSON.parse(readFileSync(file, "utf8")).nonce).toBe("someone-else");
	});
});

describe("startup error record", () => {
	it("is written, read while fresh, and cleared", async () => {
		const { paths } = makeTempHome();
		mkdirSync(paths.home, { recursive: true });
		await writeStartupError(paths.startupError, { code: "key_unavailable", message: "no passphrase" });
		expect(readStartupErrorSync(paths.startupError, 60_000)).toMatchObject({ code: "key_unavailable", message: "no passphrase", pid: process.pid });
		expect(readStartupErrorSync(paths.startupError, 60_000, () => Date.now() + 120_000)).toBeNull();
		await clearStartupError(paths.startupError);
		expect(readStartupErrorSync(paths.startupError, 60_000)).toBeNull();
	});
});

describe.skipIf(process.platform === "win32")("companion home safety", () => {
	it("creates a 0700 home, tightens read bits, and refuses one writable by others or owned by someone else", async () => {
		const { home } = makeTempHome();
		const fresh = join(home, "new-home");
		await ensureSafeHome(fresh);
		expect(statSync(fresh).mode & 0o777).toBe(0o700);

		chmodSync(fresh, 0o755);
		await ensureSafeHome(fresh);
		expect(statSync(fresh).mode & 0o777).toBe(0o700);

		chmodSync(fresh, 0o770);
		await expect(ensureSafeHome(fresh)).rejects.toThrow(/writable by other users/);
		chmodSync(fresh, 0o777);
		await expect(ensureSafeHome(fresh)).rejects.toBeInstanceOf(UnsafeHomeError);
		chmodSync(fresh, 0o700);

		await expect(ensureSafeHome(fresh, { uid: (process.getuid?.() ?? 0) + 1 })).rejects.toThrow(/owned by uid/);

		const file = join(home, "a-file");
		writeFileSync(file, "x");
		await expect(ensureSafeHome(file)).rejects.toThrow();
	});
});

describe("writeFileExclusive", () => {
	it("creates a file once and never overwrites it", async () => {
		const { home } = makeTempHome();
		const file = join(home, "once");
		expect(await writeFileExclusive(file, "first")).toBe(true);
		expect(await writeFileExclusive(file, "second")).toBe(false);
		expect(readFileSync(file, "utf8")).toBe("first");
		if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
	});
});
