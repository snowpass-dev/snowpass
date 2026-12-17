#!/usr/bin/env node
/**
 * Open the MCP Inspector against this checkout's source (via tsx — no build),
 * so it always shows the current state of the working tree.
 *
 *   npm run inspect
 *   SNOWPASS_TOOLSETS=table,instance npm run inspect        # one-off override
 *
 * Environment for the server, first match wins:
 *   1. `.env` in the repo root
 *   2. the ~/.claude.json MCP entry whose args run this repo's src/index.ts
 *      (i.e. the same config Claude Code uses for the dev server)
 * Any of those keys set in the calling shell override the file value.
 *
 * The env is handed to the Inspector through a temp config file (mode 0600,
 * removed on exit) rather than `-e` flags, so secrets never show up in `ps`.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = join(REPO_ROOT, "src/index.ts");
const TSX_CLI = join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");
const SERVER_NAME = "snowpass";

/** Find the ~/.claude.json MCP server entry that runs this repo's src/index.ts */
function claudeConfigEnv() {
	const file = join(homedir(), ".claude.json");
	if (!existsSync(file)) return null;
	const config = JSON.parse(readFileSync(file, "utf8"));
	const scopes = [config.projects?.[REPO_ROOT]?.mcpServers, config.mcpServers];
	for (const servers of scopes) {
		for (const [name, server] of Object.entries(servers ?? {})) {
			if (server.args?.some((arg) => resolve(arg) === ENTRY)) {
				return { source: `~/.claude.json (${name})`, env: server.env ?? {} };
			}
		}
	}
	return null;
}

function loadEnv() {
	const envFile = join(REPO_ROOT, ".env");
	if (existsSync(envFile)) {
		return { source: ".env", env: dotenv.parse(readFileSync(envFile)) };
	}
	return claudeConfigEnv();
}

const loaded = loadEnv();
if (!loaded) {
	console.error(
		"No server config found. Create a .env (see .env.example) or add an MCP entry " +
			"running src/index.ts to ~/.claude.json."
	);
	process.exit(1);
}

const env = { TSX_TSCONFIG_PATH: join(REPO_ROOT, "tsconfig.json"), ...loaded.env };
for (const key of Object.keys(env)) {
	if (process.env[key] !== undefined) env[key] = process.env[key];
}

const dir = mkdtempSync(join(tmpdir(), "snc-inspect-"));
const configPath = join(dir, "mcp.json");
writeFileSync(
	configPath,
	JSON.stringify({
		mcpServers: {
			[SERVER_NAME]: { command: process.execPath, args: [TSX_CLI, ENTRY], env }
		}
	}),
	{ mode: 0o600 }
);
const cleanup = () => rmSync(dir, { recursive: true, force: true });

console.error(`Inspector: env from ${loaded.source}, server from ${ENTRY}`);
const child = spawn(
	"npx",
	[
		"-y",
		"@modelcontextprotocol/inspector",
		"--web",
		"--config",
		configPath,
		"--server",
		SERVER_NAME,
		"--cwd",
		REPO_ROOT
	],
	{ stdio: "inherit", cwd: REPO_ROOT }
);

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => {
	cleanup();
	process.exit(code ?? 0);
});
