import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as nodeRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { LATEST_PROTOCOL_VERSION, Server } from "@modelcontextprotocol/server";
import { logger } from "../../utils/logger.js";
import {
	httpTokenPath,
	startHttpServer,
	type HttpServerHandle,
	type HttpServerOptions
} from "./index.js";

const listeners: HttpServerHandle[] = [];
const clients: Client[] = [];
/** Every request needs a bearer token; the suite uses this one unless a test says otherwise. */
const TOKEN = "test-only-http-token-0123456789abcdef";
const auth = { authorization: `Bearer ${TOKEN}` };
const headers = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
	...auth
};
const initialize = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: LATEST_PROTOCOL_VERSION,
		capabilities: {},
		clientInfo: { name: "http-test", version: "1" }
	}
};

function fakeFactory() {
	const servers: Server[] = [];
	const closed = vi.fn();
	const factory = vi.fn(() => {
		const server = new Server(
			{ name: "http-test", version: "1" },
			{ capabilities: { tools: {} } }
		);
		server.onclose = closed;
		server.setRequestHandler("tools/list", async () => ({
			tools: ["echo", ...(server.getClientCapabilities()?.sampling ? ["sample"] : [])].map(
				(name) => ({
					name,
					inputSchema: { type: "object" as const }
				})
			)
		}));
		server.setRequestHandler("tools/call", async (request) => ({
			content: [
				{
					type: "text",
					text: JSON.stringify({
						name: request.params.name,
						args: request.params.arguments,
						sampling: !!server.getClientCapabilities()?.sampling
					})
				}
			]
		}));
		servers.push(server);
		return server;
	});
	return { factory, servers, closed };
}

async function listen(options: HttpServerOptions = {}) {
	const fake = fakeFactory();
	const active = vi.fn();
	const handle = await startHttpServer(fake.factory, active, {
		port: 0,
		host: "127.0.0.1",
		...options
	});
	listeners.push(handle);
	return { ...fake, handle, active };
}

async function connect(url: string, sampling = false, token: string = TOKEN) {
	const client = new Client(
		{ name: sampling ? "sampling-test" : "plain-test", version: "1" },
		{ capabilities: sampling ? { sampling: {} } : {} }
	);
	const transport = new StreamableHTTPClientTransport(new URL(url), {
		requestInit: { headers: { Authorization: `Bearer ${token}` } },
		reconnectionOptions: {
			maxRetries: 0,
			maxReconnectionDelay: 1000,
			initialReconnectionDelay: 1000,
			reconnectionDelayGrowFactor: 1
		}
	});
	clients.push(client);
	await client.connect(transport);
	return { client, transport };
}

async function post(url: string, body: unknown, extraHeaders: Record<string, string> = {}) {
	const response = await fetch(url, {
		method: "POST",
		headers: { ...headers, ...extraHeaders },
		body: JSON.stringify(body)
	});
	await response.text();
	return response;
}

async function raw(
	url: string,
	options: {
		method?: string;
		host?: string;
		origin?: string;
		body?: string;
		chunked?: boolean;
		target?: string;
	} = {}
) {
	return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
		(resolve, reject) => {
			const target = new URL(url);
			let receivedResponse = false;
			const req = nodeRequest(
				{
					hostname: target.hostname,
					port: target.port,
					setHost: options.host === undefined,
					path: options.target ?? target.pathname,
					method: options.method ?? "POST",
					headers: {
						...headers,
						...(options.host !== undefined ? { Host: options.host } : {}),
						...(options.origin !== undefined ? { Origin: options.origin } : {}),
						...(options.chunked ? { "transfer-encoding": "chunked" } : {})
					}
				},
				(res) => {
					receivedResponse = true;
					let body = "";
					res.setEncoding("utf8");
					res.on("data", (chunk: string) => {
						body += chunk;
					});
					res.on("end", () =>
						resolve({ status: res.statusCode!, body, headers: res.headers })
					);
				}
			);
			req.on("error", (error) => {
				if (!receivedResponse) reject(error);
			});
			req.end(options.body ?? JSON.stringify(initialize));
		}
	);
}

beforeEach(() => {
	vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", TOKEN);
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
	await Promise.allSettled(clients.splice(0).map((client) => client.close()));
	await Promise.all(listeners.splice(0).map((handle) => handle.close()));
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe("Streamable HTTP MCP public interface", () => {
	it("initializes, lists, and calls without ServiceNow side effects", async () => {
		const { handle, factory, active } = await listen();
		const { client, transport } = await connect(handle.url);
		expect(transport.sessionId).toBeTruthy();
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["echo"]);
		expect(
			await client.callTool({ name: "echo", arguments: { value: "hello" } })
		).toMatchObject({
			content: [
				{
					type: "text",
					text: JSON.stringify({
						name: "echo",
						args: { value: "hello" },
						sampling: false
					})
				}
			]
		});
		expect(factory).toHaveBeenCalledTimes(1);
		expect(active).toHaveBeenCalledTimes(1);
	});

	it("isolates concurrent sampling-capable and plain sessions", async () => {
		const { handle, factory } = await listen();
		const [sampling, plain] = await Promise.all([
			connect(handle.url, true),
			connect(handle.url)
		]);
		expect(sampling.transport.sessionId).not.toBe(plain.transport.sessionId);
		const [sampleList, plainList] = await Promise.all([
			sampling.client.listTools(),
			plain.client.listTools()
		]);
		expect(sampleList.tools.map((tool) => tool.name)).toEqual(["echo", "sample"]);
		expect(plainList.tools.map((tool) => tool.name)).toEqual(["echo"]);
		const [sampleCall, plainCall] = await Promise.all([
			sampling.client.callTool({ name: "echo" }),
			plain.client.callTool({ name: "echo" })
		]);
		expect(sampleCall.content).toMatchObject([
			{ text: expect.stringContaining('"sampling":true') }
		]);
		expect(plainCall.content).toMatchObject([
			{ text: expect.stringContaining('"sampling":false') }
		]);
		expect(factory).toHaveBeenCalledTimes(2);
	});

	it("rejects anonymous non-initialization requests without constructing servers", async () => {
		const { handle, factory } = await listen();
		for (const body of [
			{ jsonrpc: "2.0", id: 1, method: "tools/list" },
			{ ...initialize, params: {} },
			[initialize],
			null,
			{}
		]) {
			expect((await post(handle.url, body)).status).toBe(400);
		}
		expect(factory).not.toHaveBeenCalled();
	});

	it("rejects missing and unknown sessions with protocol-appropriate statuses", async () => {
		const { handle, factory } = await listen();
		for (const method of ["GET", "DELETE"]) {
			const missing = await fetch(handle.url, { method, headers });
			await missing.text();
			expect(missing.status).toBe(400);
			const unknown = await fetch(handle.url, {
				method,
				headers: { ...headers, "mcp-session-id": "unknown" }
			});
			await unknown.text();
			expect(unknown.status).toBe(404);
		}
		expect((await post(handle.url, initialize, { "mcp-session-id": "unknown" })).status).toBe(
			404
		);
		expect(factory).not.toHaveBeenCalled();
	});

	it("routes only the configured endpoint and supported methods", async () => {
		const { handle, factory } = await listen({ path: "/rpc" });
		const health = await fetch(new URL("/healthz", handle.url), { headers: auth });
		expect(await health.json()).toEqual({ status: "ok", sessions: 0 });
		const wrong = await fetch(new URL("/mcp", handle.url), { headers: auth });
		await wrong.text();
		expect(wrong.status).toBe(404);
		const unsupported = await fetch(handle.url, { method: "PUT", headers: auth });
		await unsupported.text();
		expect(unsupported.status).toBe(405);
		expect(unsupported.headers.get("allow")).toBe("GET, POST, DELETE");
		expect(
			(await raw(handle.url, { method: "POST", target: "http://evil.example/rpc" })).status
		).toBe(400);
		expect(factory).not.toHaveBeenCalled();
		await connect(handle.url);
	});

	it("rejects invalid JSON, media types, accept headers, and oversized bodies before allocating sessions", async () => {
		const { handle, factory } = await listen();
		expect((await raw(handle.url, { body: "{" })).status).toBe(400);
		expect((await raw(handle.url, { body: "" })).status).toBe(400);
		expect((await post(handle.url, initialize, { "content-type": "text/plain" })).status).toBe(
			415
		);
		expect((await post(handle.url, initialize, { accept: "application/json" })).status).toBe(
			406
		);
		const huge = JSON.stringify({ ...initialize, padding: "x".repeat(4 * 1024 * 1024) });
		expect((await raw(handle.url, { body: huge })).status).toBe(413);
		expect((await raw(handle.url, { body: huge, chunked: true })).status).toBe(413);
		expect(factory).not.toHaveBeenCalled();
	});

	it("rejects malformed or rebinding Host and Origin headers on every path", async () => {
		const { handle, factory } = await listen();
		for (const host of [
			"evil.example",
			"[",
			"127.0.0.1:1",
			"user@127.0.0.1",
			"127.0.0.1/path",
			""
		]) {
			expect((await raw(handle.url, { host })).status).toBe(403);
		}
		for (const origin of [
			"http://evil.example",
			"null",
			"[",
			"http://127.0.0.1:1",
			`${new URL(handle.url).origin}/path`,
			""
		]) {
			expect((await raw(handle.url, { origin })).status).toBe(403);
		}
		expect(
			(await raw(handle.url, { method: "GET", target: "/healthz", host: "evil.example" }))
				.status
		).toBe(403);
		expect(factory).not.toHaveBeenCalled();
		expect(
			(await post(handle.url, initialize, { Origin: new URL(handle.url).origin })).status
		).toBe(200);
		await connect(handle.url);
	});

	it("terminates a session, closes its server, and releases capacity", async () => {
		const { handle, closed } = await listen({ maxSessions: 1 });
		const { client, transport } = await connect(handle.url);
		const id = transport.sessionId!;
		await transport.terminateSession();
		await client.close();
		expect(closed).toHaveBeenCalledTimes(1);
		expect(
			(
				await post(
					handle.url,
					{ jsonrpc: "2.0", id: 2, method: "tools/list" },
					{ "mcp-session-id": id }
				)
			).status
		).toBe(404);
		await connect(handle.url);
		expect(
			await (await fetch(new URL("/healthz", handle.url), { headers: auth })).json()
		).toEqual({
			status: "ok",
			sessions: 1
		});
	});

	it("bounds sessions including simultaneous initializations", async () => {
		const { handle, factory } = await listen({ maxSessions: 1 });
		const responses = await Promise.all([
			post(handle.url, initialize),
			post(handle.url, initialize)
		]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 503]);
		expect(factory).toHaveBeenCalledTimes(1);
	});

	it("expires an abandoned session and releases its capacity", async () => {
		const { handle, closed } = await listen({ maxSessions: 1, idleTimeoutMs: 50 });
		const response = await post(handle.url, initialize);
		const id = response.headers.get("mcp-session-id")!;
		await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
		expect(
			(
				await post(
					handle.url,
					{ jsonrpc: "2.0", id: 2, method: "tools/list" },
					{ "mcp-session-id": id }
				)
			).status
		).toBe(404);
		expect((await post(handle.url, initialize)).status).toBe(200);
	});

	it("does not expire an active tool call while its response is pending", async () => {
		const { handle, servers, closed } = await listen({ idleTimeoutMs: 50 });
		const { client } = await connect(handle.url);
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const entered = vi.fn();
		servers[0].setRequestHandler("tools/call", async () => {
			entered();
			await pending;
			return { content: [{ type: "text", text: "completed" }] };
		});
		const call = client.callTool({ name: "echo" });
		try {
			await vi.waitFor(() => expect(entered).toHaveBeenCalled());
			await new Promise((resolve) => setTimeout(resolve, 120));
			expect(closed).not.toHaveBeenCalled();
		} finally {
			release();
		}
		expect(await call).toMatchObject({ content: [{ text: "completed" }] });
	});

	it("closes all sessions and the listener idempotently without registering signals", async () => {
		const signals = { term: process.listeners("SIGTERM"), int: process.listeners("SIGINT") };
		const { handle, closed } = await listen();
		await Promise.all([connect(handle.url), connect(handle.url)]);
		const first = handle.close();
		expect(handle.close()).toBe(first);
		await first;
		expect(closed).toHaveBeenCalledTimes(2);
		expect(process.listeners("SIGTERM")).toEqual(signals.term);
		expect(process.listeners("SIGINT")).toEqual(signals.int);
		await expect(fetch(handle.url)).rejects.toThrow();
		await handle.close();
	});

	it("closes an open GET event stream along with its session", async () => {
		const { handle, closed } = await listen();
		const initialized = await post(handle.url, initialize);
		const stream = await fetch(handle.url, {
			headers: {
				...auth,
				accept: "text/event-stream",
				"mcp-session-id": initialized.headers.get("mcp-session-id")!,
				"mcp-protocol-version": LATEST_PROTOCOL_VERSION
			}
		});
		expect(stream.status).toBe(200);
		const reader = stream.body!.getReader();
		const ended = (async () => {
			try {
				while (!(await reader.read()).done) {}
			} catch {
				return;
			} finally {
				reader.releaseLock();
			}
		})();
		await handle.close();
		await ended;
		expect(closed).toHaveBeenCalledTimes(1);
	});

	it("cleans up construction failures without leaking capacity", async () => {
		const fake = fakeFactory();
		const factory = vi
			.fn()
			.mockImplementationOnce(() => {
				throw new Error("private failure");
			})
			.mockImplementation(fake.factory);
		const handle = await startHttpServer(factory, vi.fn(), {
			port: 0,
			host: "127.0.0.1",
			maxSessions: 1
		});
		listeners.push(handle);
		const response = await raw(handle.url);
		expect(response.status).toBe(500);
		expect(response.body).not.toContain("private failure");
		expect(logger.error).toHaveBeenCalledWith(
			{ error: "private failure" },
			"MCP HTTP request failed"
		);
		await connect(handle.url);
	});

	it("cleans up failed transport connection and releases capacity", async () => {
		const fake = fakeFactory();
		const failed = new Server({ name: "failed-test", version: "1" });
		vi.spyOn(failed, "connect").mockRejectedValueOnce(new Error("connect failure"));
		const close = vi.spyOn(failed, "close");
		const factory = vi.fn().mockReturnValueOnce(failed).mockImplementation(fake.factory);
		const handle = await startHttpServer(factory, vi.fn(), {
			port: 0,
			host: "127.0.0.1",
			maxSessions: 1
		});
		listeners.push(handle);
		expect((await raw(handle.url)).status).toBe(500);
		expect(close).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledWith(
			{ error: "connect failure" },
			"MCP HTTP request failed"
		);
		await connect(handle.url);
	});

	it("releases session capacity even when transport cleanup rejects", async () => {
		const fake = fakeFactory();
		const failed = fake.factory();
		const originalConnect = failed.connect.bind(failed);
		failed.connect = async (transport) => {
			const originalClose = transport.close.bind(transport);
			transport.close = async () => {
				await originalClose();
				throw new Error("transport close failure");
			};
			await originalConnect(transport);
		};
		const factory = vi.fn().mockReturnValueOnce(failed).mockImplementation(fake.factory);
		const handle = await startHttpServer(factory, vi.fn(), {
			port: 0,
			host: "127.0.0.1",
			maxSessions: 1
		});
		listeners.push(handle);
		const { client, transport } = await connect(handle.url);
		await transport.terminateSession();
		await client.close();
		expect((await post(handle.url, initialize)).status).toBe(200);
		await expect(handle.close()).resolves.toBeUndefined();
	});

	it("supports authenticated wildcard binds through a usable loopback URL", async () => {
		const { handle } = await listen({ host: "0.0.0.0" });
		expect(new URL(handle.url).hostname).toBe("127.0.0.1");
		await connect(handle.url);
	});

	it("authenticates every route, /healthz included, before any server is constructed", async () => {
		const { handle, factory } = await listen();
		const anonymous = { "content-type": "application/json", accept: headers.accept };
		for (const authorization of [undefined, "Bearer incorrect", `Bearer ${TOKEN}x`, TOKEN]) {
			const response = await fetch(handle.url, {
				method: "POST",
				headers: authorization ? { ...anonymous, authorization } : anonymous,
				body: JSON.stringify(initialize)
			});
			await response.text();
			expect(response.status, String(authorization)).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe("Bearer");
		}
		const health = await fetch(new URL("/healthz", handle.url));
		await health.text();
		expect(health.status).toBe(401);
		expect(factory).not.toHaveBeenCalled();
		await connect(handle.url);
	});

	it("refuses an unauthenticated non-loopback bind and a configured token that is too short", async () => {
		const fake = fakeFactory();
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", "");
		await expect(
			startHttpServer(fake.factory, vi.fn(), { port: 0, host: "0.0.0.0" })
		).rejects.toThrow("SNC_MCP_HTTP_AUTH_TOKEN");
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", "x".repeat(31));
		await expect(
			startHttpServer(fake.factory, vi.fn(), { port: 0, host: "127.0.0.1" })
		).rejects.toThrow("at least 32 characters");
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", `${"x".repeat(32)} y`);
		await expect(
			startHttpServer(fake.factory, vi.fn(), { port: 0, host: "127.0.0.1" })
		).rejects.toThrow("printable ASCII");
		expect(fake.factory).not.toHaveBeenCalled();
	});
});

describe("generated HTTP bearer token", () => {
	let stateRoot: string;

	beforeEach(() => {
		stateRoot = mkdtempSync(join(tmpdir(), "snmcp-http-token-"));
		// Both, so the real state dir is never touched on any platform.
		vi.stubEnv("XDG_STATE_HOME", stateRoot);
		vi.stubEnv("LOCALAPPDATA", stateRoot);
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", "");
	});

	afterEach(() => {
		rmSync(stateRoot, { recursive: true, force: true });
	});

	it("creates <state dir>/http.token once, owner-only, prints its path but never its value, and reuses it", async () => {
		const file = httpTokenPath();
		expect(file).toBe(join(stateRoot, "servicenow-mcp", "http.token"));
		const stderr = vi.mocked(console.error);

		const first = await listen();
		const token = readFileSync(file, "utf8").trim();
		expect(token.length).toBeGreaterThanOrEqual(32);
		if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
		const printed = stderr.mock.calls.map((call) => call.join(" ")).join("\n");
		expect(printed).toContain(file);
		expect(printed).not.toContain(token);
		expect((await post(first.handle.url, initialize, { authorization: "" })).status).toBe(401);
		await connect(first.handle.url, false, token);

		const second = await listen();
		expect(readFileSync(file, "utf8").trim()).toBe(token);
		await connect(second.handle.url, false, token);
	});

	it("refuses a token file that is too short instead of serving with it", async () => {
		const file = httpTokenPath();
		await listen();
		writeFileSync(file, "short\n");
		const fake = fakeFactory();
		await expect(
			startHttpServer(fake.factory, vi.fn(), { port: 0, host: "127.0.0.1" })
		).rejects.toThrow("delete the file to generate a new one");
	});

	it("prefers SNC_MCP_HTTP_AUTH_TOKEN and then writes no token file", async () => {
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", TOKEN);
		const { handle } = await listen();
		await connect(handle.url);
		expect(() => statSync(httpTokenPath())).toThrow();
	});
});
