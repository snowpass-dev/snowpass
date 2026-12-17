/**
 * The real entrypoint with no default instance, as the Claude Code plugin
 * launches it when the optional userConfig fields are left empty: values
 * arrive as "" or as an unexpanded "${user_config.*}". The server must start,
 * list its tools, and answer a call without instanceUrl with a clear error.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const fn of cleanup.splice(0)) await fn().catch(() => undefined);
});

async function start(extraEnv: Record<string, string>) {
	const directory = await mkdtemp(join(tmpdir(), "servicenow-nodefault-"));
	// An empty .env of its own: the child never reads a real user config file.
	const envFile = join(directory, "servicenow-mcp.env");
	await writeFile(envFile, "");
	const stderr: string[] = [];
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: ["--import", pathToFileURL(require.resolve("tsx")).href, join(projectRoot, "src/index.ts")],
		cwd: directory,
		env: {
			PATH: process.env.PATH ?? "",
			HOME: directory,
			USERPROFILE: directory,
			APPDATA: directory,
			XDG_CONFIG_HOME: directory,
			SNC_ENV_FILE: envFile,
			XDG_STATE_HOME: directory,
			XDG_DATA_HOME: directory,
			NODE_ENV: "test",
			LOG_LEVEL: "error",
			TSX_TSCONFIG_PATH: join(projectRoot, "tsconfig.json"),
			SNC_COMPANION_AUTOSTART: "false",
			SNC_COMPANION_HOME: join(directory, "companion"),
			...extraEnv
		},
		stderr: "pipe"
	});
	transport.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk.toString()));
	const client = new Client({ name: "no-default-instance", version: "1.0.0" });
	cleanup.push(async () => {
		await client.close();
		await rm(directory, { recursive: true, force: true });
	});
	await client.connect(transport);
	return { client, stderr: () => stderr.join("") };
}

describe("no default instance", () => {
	it.each([
		["unset", {}],
		["empty plugin values", { SNC_BASE_URL: "", SNC_USER: "", SNC_PASS: "", SNC_AUTH_TYPE: "", SNC_TOOLSETS: "" }],
		[
			"unexpanded plugin placeholders",
			{
				SNC_BASE_URL: "${user_config.snc_base_url}",
				SNC_USER: "${user_config.snc_user}",
				SNC_PASS: "${user_config.snc_pass}",
				SNC_AUTH_TYPE: "${user_config.snc_auth_type}",
				SNC_TOOLSETS: "${user_config.snc_toolsets}",
				SNC_COMPANION_PORT: "${user_config.snc_companion_port}"
			}
		]
	])("starts with SNC_BASE_URL %s and tells calls without instanceUrl what to do", async (_label, env) => {
		const { client, stderr } = await start(env as Record<string, string>);
		const { tools } = await client.listTools();
		expect(tools.length, stderr()).toBe(59);

		const result = await client.callTool({ name: "get_table_record", arguments: { table: "incident", sys_id: "0".repeat(32) } });
		expect(result.isError).toBe(true);
		const text = (result.content as { type: string; text: string }[])[0].text;
		expect(text).toContain("no default instance is configured");
		expect(text).toContain("Pass instanceUrl");
		expect(text).not.toMatch(/localhost:8080|admin/);
	}, 30000);
});

describe("default instance without credentials", () => {
	it("starts with only SNC_BASE_URL and serves calls without instanceUrl through the companion", async () => {
		const { client, stderr } = await start({
			SNC_BASE_URL: "https://dev12345.service-now.com",
			SNC_USER: "",
			SNC_PASS: ""
		});
		const { tools } = await client.listTools();
		expect(tools.length, stderr()).toBe(59);
		expect(stderr()).toContain(
			"Default instance https://dev12345.service-now.com has no credentials configured"
		);

		// Autostart is off in the test, so the browser-session lane fails at the
		// companion, not with "no default instance" or a missing-credentials crash.
		const result = await client.callTool({
			name: "get_table_record",
			arguments: { table: "incident", sys_id: "0".repeat(32) }
		});
		expect(result.isError).toBe(true);
		const text = (result.content as { type: string; text: string }[])[0].text;
		expect(text).not.toContain("no default instance is configured");
		expect(text).not.toContain("Missing required environment variables");
		expect(text).toMatch(/companion|credential/i);
	}, 30000);
});
