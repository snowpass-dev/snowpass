import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	Client,
	InMemoryTransport,
	StreamableHTTPClientTransport
} from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { createServer, setActiveServer, stopServer } from "./index.js";

const root = fileURLToPath(new URL("../..", import.meta.url));

function environment(stateDir: string, transport: string): NodeJS.ProcessEnv {
	// An empty .env of its own: the child never reads a real user config file.
	const envFile = join(stateDir, "servicenow-mcp.env");
	writeFileSync(envFile, "");
	return {
		...process.env,
		HOME: stateDir,
		NODE_ENV: "test",
		SNC_AUTH_TYPE: "basic",
		SNC_BASE_URL: "http://127.0.0.1:1",
		SNC_USER: "test-user",
		SNC_PASS: "test-password",
		SNC_TOOLSETS: "all",
		SNC_MCP_TRANSPORT: transport,
		SNC_MCP_HTTP_HOST: "127.0.0.1",
		SNC_MCP_HTTP_PORT: "0",
		SNC_MCP_HTTP_PATH: "/mcp",
		SNC_MCP_HTTP_AUTH_TOKEN: "",
		XDG_CONFIG_HOME: stateDir,
		SNC_ENV_FILE: envFile,
		XDG_DATA_HOME: stateDir,
		XDG_CACHE_HOME: stateDir,
		XDG_STATE_HOME: stateDir,
		// win32 resolves the state and config dirs from these, not XDG_*.
		LOCALAPPDATA: stateDir,
		APPDATA: stateDir,
		USERPROFILE: stateDir,
		SNC_COMPANION_AUTOSTART: "false",
		DOTENV_CONFIG_QUIET: "true",
		LOG_LEVEL: "fatal"
	};
}

describe("server lifecycle", () => {
	it("closes the active MCP connection when shutdown is requested repeatedly", async () => {
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const server = createServer();
		const client = new Client({ name: "shutdown-test", version: "1.0.0" });
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			setActiveServer(server);
			await Promise.all([stopServer(), stopServer(), stopServer()]);
			await expect(client.ping()).rejects.toThrow();
		} finally {
			await client.close();
			await server.close();
		}
	});

	it("rejects an unknown transport instead of silently starting stdio", () => {
		const stateDir = mkdtempSync(join(tmpdir(), "mcp-invalid-transport-"));
		try {
			const result = spawnSync(process.execPath, ["--import", "tsx", "src/index.ts"], {
				cwd: root,
				env: environment(stateDir, "invalid"),
				input: "",
				encoding: "utf8",
				// A cold tsx start is slow on Windows runners.
				timeout: 30000
			});
			expect(result.error).toBeUndefined();
			expect(result.status).toBe(1);
			expect(result.stderr).toContain("Unsupported MCP transport: invalid");
			expect(result.stdout).toBe("");
		} finally {
			rmSync(stateDir, { recursive: true, force: true });
		}
	}, 35000);

	// Windows has no POSIX signals: child.kill() terminates without running handlers.
	it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
		"closes every HTTP session and the listener when the real entrypoint receives %s",
		async (signal) => {
			const stateDir = mkdtempSync(join(tmpdir(), "mcp-http-shutdown-"));
			const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
				cwd: root,
				env: environment(stateDir, "http"),
				stdio: ["ignore", "pipe", "pipe"]
			});
			const exited = once(child, "exit");
			const clients: Client[] = [];
			let stderr = "";
			let stdout = "";
			child.stderr.on("data", (chunk) => {
				stderr += String(chunk);
			});
			child.stdout.on("data", (chunk) => {
				stdout += String(chunk);
			});
			try {
				const { endpoint, tokenFile } = await vi.waitFor(
					() => {
						expect(child.exitCode, stderr).toBeNull();
						const match = stderr.match(
							/Streamable HTTP endpoint: (http:\/\/127\.0\.0\.1:\d+\/mcp)/
						);
						const token = stderr.match(/HTTP bearer token written to: (.+?) \(send/);
						if (!match || !token) throw new Error("HTTP endpoint not announced");
						return { endpoint: new URL(match[1]), tokenFile: token[1] };
					},
					{ timeout: 5000 }
				);
				// Loopback without SNC_MCP_HTTP_AUTH_TOKEN: a generated token in the state dir.
				expect(tokenFile).toBe(join(stateDir, "servicenow-mcp", "http.token"));
				const token = readFileSync(tokenFile, "utf8").trim();
				expect(stderr).not.toContain(token);
				const auth = { authorization: `Bearer ${token}` };
				for (const sampling of [false, true]) {
					const client = new Client(
						{ name: `shutdown-${sampling}`, version: "1.0.0" },
						{ capabilities: sampling ? { sampling: {} } : {} }
					);
					clients.push(client);
					await client.connect(
						new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: auth } })
					);
					expect((await client.listTools()).tools).toHaveLength(59);
					// ARB, story and session_timeout_one_day; resources stay at two.
					expect((await client.listPrompts()).prompts).toHaveLength(3);
					expect((await client.listResources()).resources).toHaveLength(2);
				}
				const healthUrl = new URL("/healthz", endpoint);
				const anonymous = await fetch(healthUrl);
				await anonymous.text();
				expect(anonymous.status).toBe(401);
				expect(await (await fetch(healthUrl, { headers: auth })).json()).toEqual({
					status: "ok",
					sessions: 2
				});
				const stream = await fetch(endpoint, {
					headers: {
						...auth,
						accept: "text/event-stream",
						"mcp-session-id": "unknown"
					}
				});
				expect(stream.status).toBe(404);
				await stream.text();
				child.kill(signal);
				await vi.waitFor(() => expect(child.exitCode, stderr).toBe(0), { timeout: 5000 });
				expect(await exited).toEqual([0, null]);
				await expect(fetch(healthUrl)).rejects.toThrow();
				expect(stdout).toBe("");
			} finally {
				if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
				await exited;
				await Promise.allSettled(clients.map((client) => client.close()));
				rmSync(stateDir, { recursive: true, force: true });
			}
		},
		15000
	);
});
