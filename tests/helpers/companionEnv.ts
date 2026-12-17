/**
 * Vitest setup that runs before any test module is imported: keeps every test
 * away from the real companion home, OS keychain and auto-spawn.
 *
 * - SNC_COMPANION_HOME: a fresh temporary directory per test file worker
 * - SNC_COMPANION_KEYCHAIN=0: key file only, never the OS keychain
 * - SNC_COMPANION_AUTOSTART=false: the MCP never spawns a companion
 * - SNC_COMPANION_TOKEN: a fixed MCP token, so no token file is read
 * - SNC_ENV_FILE: an empty file, so no user .env is loaded
 *
 * Tests that need a different value set and restore it themselves.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

export const TEST_MCP_TOKEN = "snmcp_mcp_test-0123456789abcdefghijklmnopqrstuvwxyz";

const home = mkdtempSync(join(tmpdir(), "snmcp-test-home-"));
process.env.SNC_COMPANION_HOME = home;
process.env.SNC_COMPANION_KEYCHAIN = "0";
process.env.SNC_COMPANION_AUTOSTART = "false";
process.env.SNC_COMPANION_TOKEN = TEST_MCP_TOKEN;
// An empty env file: a real user-config .env never leaks into tests.
const envFile = join(home, "test.env");
writeFileSync(envFile, "");
process.env.SNC_ENV_FILE = envFile;
delete process.env.SNC_COMPANION_URL;
delete process.env.SNC_COMPANION_KEY;
delete process.env.SNC_COMPANION_PASSPHRASE;
delete process.env.SNC_BROWSER;

afterAll(() => {
	rmSync(home, { recursive: true, force: true });
});
