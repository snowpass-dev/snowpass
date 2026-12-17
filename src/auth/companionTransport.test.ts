/**
 * companionFetch: start-on-refusal and the AUTOSTART=false fast path. The
 * spawn itself is replaced by starting an in-process test companion on the
 * discovered port.
 */
import { createServer } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_MCP_TOKEN } from "../../tests/helpers/companionEnv.js";
import { cleanupTempHomes, startTestCompanion, type TestCompanion } from "../../tests/helpers/companionHarness.js";

const spawned = vi.hoisted(() => ({ companion: null as TestCompanion | null, calls: 0, port: 0 }));
vi.mock("../companion/spawn.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../companion/spawn.js")>();
	return {
		...actual,
		ensureCompanion: vi.fn(async (options: { forceStart?: boolean }) => {
			spawned.calls++;
			const endpoint = actual.discoverCompanion({ configPort: null });
			if (!options.forceStart && !actual.autostartEnabled()) return { state: "disabled", endpoint, reason: "off" };
			spawned.companion = await startTestCompanion({ port: endpoint.port, env: { SNC_COMPANION_TOKEN: TEST_MCP_TOKEN } });
			return { state: "running", endpoint, health: {}, spawned: true, restarted: false };
		})
	};
});

import { companionFetch, ensureCompanionRunning, resetCompanionTransport } from "./companionTransport.js";

const KEYS = ["SNC_COMPANION_URL", "SNC_COMPANION_AUTOSTART"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

async function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
}

beforeEach(async () => {
	spawned.calls = 0;
	spawned.port = await freePort();
	process.env.SNC_COMPANION_URL = `http://127.0.0.1:${spawned.port}`;
	resetCompanionTransport();
});

afterEach(async () => {
	await spawned.companion?.close();
	spawned.companion = null;
	cleanupTempHomes();
	for (const k of KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	resetCompanionTransport();
});

describe("companionFetch", () => {
	it("starts the companion once when nothing answers, then retries the request", async () => {
		process.env.SNC_COMPANION_AUTOSTART = "true";
		const response = await companionFetch("/companion/status");
		expect(response.status).toBe(200);
		expect(spawned.calls).toBe(1);
		expect((await companionFetch("/companion/status")).status).toBe(200);
		expect(spawned.calls).toBe(1);
	});

	it("makes no start attempt with SNC_COMPANION_AUTOSTART=false", async () => {
		process.env.SNC_COMPANION_AUTOSTART = "false";
		await expect(companionFetch("/companion/status")).rejects.toThrow();
		expect(spawned.calls).toBe(0);
		expect(await ensureCompanionRunning()).toMatchObject({ state: "disabled" });
		expect(spawned.calls).toBe(0);
	});

	it("never starts a companion for an explicit port", async () => {
		process.env.SNC_COMPANION_AUTOSTART = "true";
		await expect(companionFetch("/health", {}, { port: spawned.port })).rejects.toThrow();
		expect(spawned.calls).toBe(0);
	});

	it("shares one start attempt between concurrent requests", async () => {
		process.env.SNC_COMPANION_AUTOSTART = "true";
		const results = await Promise.all([companionFetch("/companion/status"), companionFetch("/companion/status")]);
		expect(results.map((r) => r.status)).toEqual([200, 200]);
		expect(spawned.calls).toBe(1);
	});
});
