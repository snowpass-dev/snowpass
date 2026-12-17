/**
 * Offline `companion reset --yes`: the way out when the companion refuses to
 * start because its key is unavailable. Temp homes, in-memory keychain.
 */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startCompanionServer } from "./bootstrap.js";
import { KeyManager } from "./crypto.js";
import { createMemoryKeychain } from "./keychain.js";
import { HomeLockedError } from "./lock.js";
import { offlineReset } from "./offline.js";
import { CredentialStore } from "./store.js";
import { cleanupTempHomes, makeTempHome } from "../../tests/helpers/companionHarness.js";

afterEach(() => cleanupTempHomes());

describe("offlineReset", () => {
	it("refuses while a live companion holds the home", async () => {
		const home = makeTempHome();
		const handle = await startCompanionServer({
			port: 0,
			paths: home.paths,
			version: "1.0.0",
			managedBy: "manual",
			env: home.env,
			keys: new KeyManager({ env: home.env, keyFile: home.paths.keyFile, loadKeychain: async () => null })
		});
		try {
			await expect(offlineReset(home.paths, { env: home.env })).rejects.toBeInstanceOf(HomeLockedError);
			expect(existsSync(home.paths.store)).toBe(true);
		} finally {
			await handle.close();
		}
	});

	it("deletes the store and its key (file or keychain entry), keeps mcp.token and quarantined files", async () => {
		for (const source of ["file", "keychain"] as const) {
			const home = makeTempHome();
			const keychain = createMemoryKeychain();
			const env = { ...home.env, SNC_COMPANION_KEYCHAIN: source === "keychain" ? "1" : "0" };
			const keys = new KeyManager({ env, keyFile: home.paths.keyFile, loadKeychain: async () => keychain });
			const store = await CredentialStore.open({ storeFile: home.paths.store, keys });
			await store.setInstance("https://acme.service-now.com", { token: "t", cookie: null });
			writeFileSync(home.paths.mcpToken, "snmcp_mcp_" + "x".repeat(43));
			writeFileSync(path.join(home.home, "store.enc.bad-2026"), "old");
			expect(keychain.entries.size).toBe(source === "keychain" ? 1 : 0);

			const result = await offlineReset(home.paths, { env, loadKeychain: async () => keychain });
			expect(result).toEqual({ removedStore: true, keptBadFiles: ["store.enc.bad-2026"] });
			expect(keychain.entries.size).toBe(0);
			expect(readdirSync(home.home).sort()).toEqual(["mcp.token", "store.enc.bad-2026"]);
		}
	});
});
