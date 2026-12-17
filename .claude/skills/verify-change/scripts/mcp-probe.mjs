#!/usr/bin/env node
/**
 * Drive this repo's MCP server over stdio and record what came back.
 *
 *   node .claude/skills/verify-change/scripts/mcp-probe.mjs doctor
 *   node .claude/skills/verify-change/scripts/mcp-probe.mjs tools
 *   node .claude/skills/verify-change/scripts/mcp-probe.mjs call get_me --args '{}'
 *   node .claude/skills/verify-change/scripts/mcp-probe.mjs call get_instance_info \
 *     --args '{"instanceUrl":"https://dev123456.service-now.com"}'
 *
 * Options:
 *   --entry <name>     MCP entry in ~/.claude.json to take the server env from
 *                      (default: snowpass-dev). Secrets are read, never printed.
 *   --source dist|src  Drive the built artifact (default) or tsx over src.
 *   --run-dir <path>   Where evidence goes (default <repo>/.verify/runs/<runId>).
 *   --instance <url>   Shorthand for adding instanceUrl to the call's arguments.
 *
 * Evidence: evidence.json (every call, status, ms, truncated response) and
 * transcript.jsonl (one line per call, full text). Both survive cleanup; .verify/ is gitignored.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SECRET = /pass|token|cookie|secret|authorization|apikey|api_key/i;

const argv = process.argv.slice(2);
const command = argv[0] ?? "doctor";
const flag = (name, fallback) => {
	const i = argv.indexOf(`--${name}`);
	return i === -1 ? fallback : argv[i + 1];
};
const entryName = flag("entry", "snowpass-dev");
const source = flag("source", "dist");
const instance = flag("instance", null);
const runId = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = resolve(flag("run-dir", join(REPO_ROOT, ".verify", "runs", runId)));

function serverEnv() {
	// Zero-config default: with no ~/.claude.json entry, the server runs with
	// no env at all (browser-SSO auth). An entry, when present, supplies env.
	const file = join(homedir(), ".claude.json");
	let entry = null;
	if (existsSync(file)) {
		const cfg = JSON.parse(readFileSync(file, "utf8"));
		const entries = { ...(cfg.mcpServers ?? {}) };
		for (const project of Object.values(cfg.projects ?? {})) Object.assign(entries, project?.mcpServers ?? {});
		entry = entries[entryName] ?? null;
	}
	// Same precedence as .scripts/inspect.mjs: a key exported in the calling shell wins over the
	// entry's value, so one-off overrides (a different port, a different instance) need no edit.
	const overrides = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => /^(SNOWPASS_|LOG_LEVEL$)/.test(key))
	);
	return {
		PATH: process.env.PATH,
		HOME: process.env.HOME,
		...(entry?.env ?? {}),
		...overrides,
		SNOWPASS_TELEMETRY_ENABLED: "false",
		SNOWPASS_TELEMETRY_STATE_DIR: join(runDir, "telemetry"),
		LOG_LEVEL: "error"
	};
}

function launch(env) {
	if (source === "dist") {
		const entry = join(REPO_ROOT, "dist/index.js");
		if (!existsSync(entry)) throw new Error("dist/index.js is missing — run `npm run build` first, or pass --source src");
		return { command: process.execPath, args: [entry] };
	}
	return { command: process.execPath, args: [join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"), join(REPO_ROOT, "src/index.ts")] };
}

const sha = (path) => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16) : null);
const redact = (value) =>
	value && typeof value === "object"
		? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET.test(k) ? "<redacted>" : v]))
		: value;

async function main() {
	mkdirSync(runDir, { recursive: true });
	const evidence = { runId, command, source, runDir, repo: REPO_ROOT, startedAt: new Date().toISOString(), calls: [] };
	const env = serverEnv();
	const transport = new StdioClientTransport({ ...launch(env), cwd: REPO_ROOT, env, stderr: "pipe" });
	const client = new Client({ name: "verify-probe", version: "0.0.1" }, { capabilities: {} });
	const record = (name, extra) => {
		evidence.calls.push({ name, ...extra });
		console.error(`[${name}] ${JSON.stringify(extra).slice(0, 400)}`);
	};

	try {
		await client.connect(transport);
		const info = client.getServerVersion();
		const { tools } = await client.listTools();
		const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
		const badSchemas = tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name);
		const samplingTools = tools.filter((t) => t.name.startsWith("summarize_")).length;

		if (command === "doctor") {
			const nvmrc = existsSync(join(REPO_ROOT, ".nvmrc")) ? readFileSync(join(REPO_ROOT, ".nvmrc"), "utf8").trim() : null;
			const engines = pkg.engines?.node ?? null;
			const floor = /(\d+)\.(\d+)\.(\d+)/.exec(engines ?? "");
			const cur = process.version.slice(1).split(".").map(Number);
			const satisfiesEngines = floor
				? cur[0] > Number(floor[1]) ||
					(cur[0] === Number(floor[1]) &&
						(cur[1] > Number(floor[2]) || (cur[1] === Number(floor[2]) && cur[2] >= Number(floor[3]))))
				: "no engines.node";
			const contract = "auth/contracts/credential-store-v2.json";
			const distContract = sha(join(REPO_ROOT, "dist", contract));
			const srcContract = sha(join(REPO_ROOT, "src", contract));
			const report = {
				node: process.version,
				nvmrc,
				// .nvmrc is the floor, not an exact pin: 24.18.0 satisfies 24.2.0.
				nvmrcMajorMatches: nvmrc ? process.version.slice(1).split(".")[0] === nvmrc.split(".")[0] : "no .nvmrc",
				engines,
				satisfiesEngines,
				server: `${info?.name}@${info?.version}`,
				versionMatchesPackage: info?.version === pkg.version,
				toolCount: tools.length,
				samplingDependentListed: samplingTools,
				badSchemas,
				distContractMatchesVendored: distContract !== null && distContract === srcContract,
				distPresent: source === "dist" ? existsSync(join(REPO_ROOT, "dist/index.js")) : "n/a (--source src)"
			};
			record("doctor", report);
			console.log(JSON.stringify(report, null, 2));
		} else if (command === "tools") {
			const names = tools.map((t) => t.name).sort();
			record("tools", { count: names.length });
			console.log(JSON.stringify({ count: names.length, names }, null, 2));
		} else if (command === "call") {
			const tool = argv[1];
			if (!tool) throw new Error("call needs a tool name: call <tool> --args '<json>'");
			const args = JSON.parse(flag("args", "{}"));
			if (instance) args.instanceUrl = instance;
			record("call", { tool, args: redact(args), status: "sending" });
			const started = Date.now();
			// First-time browser-SSO logins can take minutes; don't let the MCP
			// client's default 60s request timeout cut them off.
			const result = await client.callTool(
				{ name: tool, arguments: args },
				undefined,
				{ timeout: 300_000 }
			);
			const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
			const entry = { tool, ms: Date.now() - started, isError: result.isError === true, bytes: text.length, text: text.slice(0, 4000) };
			record("call", { tool, ms: entry.ms, isError: entry.isError, bytes: entry.bytes });
			writeFileSync(join(runDir, "transcript.jsonl"), JSON.stringify(entry) + "\n");
			console.log(JSON.stringify({ runDir, ...entry, text: undefined, head: text.slice(0, 600) }, null, 2));
		} else {
			throw new Error(`unknown command "${command}" — use doctor, tools, or call`);
		}
	} finally {
		writeFileSync(join(runDir, "evidence.json"), JSON.stringify(evidence, null, 2));
		await client.close().catch(() => {});
	}
}

main().catch((error) => {
	console.error(`verify-probe: ${error.message}`);
	process.exit(1);
});
