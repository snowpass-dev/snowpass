/**
 * pair_browser_extension against a real companion (temp home, ephemeral
 * port). Starting the companion is mocked: the test companion is already up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

const ensure = vi.hoisted(() => ({ result: null as unknown }));
vi.mock("@auth/companionTransport.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../auth/companionTransport.js")>();
	return { ...actual, ensureCompanionRunning: vi.fn(async () => ensure.result) };
});

import { ensureCompanionRunning, resetCompanionTransport } from "@auth/companionTransport.js";
import { handlePairBrowserExtension, pairBrowserExtensionTool } from "./pairBrowserExtension.js";
import { EXT_ORIGIN, cleanupTempHomes, completePairing, startTestCompanion, type TestCompanion } from "../../../tests/helpers/companionHarness.js";

const saved = { url: process.env.SNC_COMPANION_URL, home: process.env.SNC_COMPANION_HOME, token: process.env.SNC_COMPANION_TOKEN };
let companion: TestCompanion;

beforeEach(async () => {
	companion = await startTestCompanion();
	process.env.SNC_COMPANION_URL = companion.handle.url;
	process.env.SNC_COMPANION_HOME = companion.paths.home;
	delete process.env.SNC_COMPANION_TOKEN;
	resetCompanionTransport();
	ensure.result = { state: "running", endpoint: {}, health: {}, spawned: false, restarted: false };
});

afterEach(async () => {
	await companion.close();
	cleanupTempHomes();
	for (const [key, value] of [
		["SNC_COMPANION_URL", saved.url],
		["SNC_COMPANION_HOME", saved.home],
		["SNC_COMPANION_TOKEN", saved.token]
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	resetCompanionTransport();
});

const parse = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text);

describe("pair_browser_extension", () => {
	it("is a no-argument tool with an optional label", () => {
		expect(pairBrowserExtensionTool.name).toBe("pair_browser_extension");
		expect(pairBrowserExtensionTool.inputSchema.required).toEqual([]);
		expect(Object.keys(pairBrowserExtensionTool.inputSchema.properties ?? {})).toEqual(["label"]);
	});

	it("starts the companion if needed and returns a code the extension can complete", async () => {
		const result = await handlePairBrowserExtension({ label: "Work Chrome" });
		expect(result.isError).toBeUndefined();
		const body = parse(result);
		expect(body).toEqual({
			code: expect.stringMatching(new RegExp(`^${companion.port}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$`)),
			expiresAt: expect.any(String),
			instructions: expect.stringContaining("press Pair")
		});
		expect(vi.mocked(ensureCompanionRunning)).toHaveBeenCalledWith({ forceStart: true });

		const completed = await completePairing(companion.port, body.code, EXT_ORIGIN);
		expect(completed.response.status).toBe(200);
		expect(completed.token).toMatch(/^snmcp_ext_/);
		const status = await companion.mcp({ path: "/companion/status" });
		expect(status.body.pairings).toEqual([expect.objectContaining({ label: "Work Chrome", extensionOrigin: EXT_ORIGIN })]);
	});

	it("explains how to start the companion when it cannot be started", async () => {
		ensure.result = { state: "failed", endpoint: {}, reason: "The companion did not start on port 47600 within 5s" };
		const result = await handlePairBrowserExtension({});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("servicenow-mcp companion start");
		expect(result.content[0].text).toContain("did not start");
	});
});
