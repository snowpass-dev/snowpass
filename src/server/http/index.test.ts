import { describe, it, expect, vi } from "vitest";
import { Server } from "@modelcontextprotocol/server";
import {
	resolveListenOptions,
	DEFAULT_HTTP_PORT,
	DEFAULT_HTTP_HOST,
	startHttpServer
} from "./index.js";

describe("resolveListenOptions", () => {
	it("falls back to localhost defaults when no env is set", () => {
		expect(resolveListenOptions({})).toEqual({
			port: DEFAULT_HTTP_PORT,
			host: DEFAULT_HTTP_HOST,
			path: "/mcp"
		});
	});

	it("reads port, host and path from the environment", () => {
		const opts = resolveListenOptions({
			SNC_MCP_HTTP_PORT: "8080",
			SNC_MCP_HTTP_HOST: "0.0.0.0",
			SNC_MCP_HTTP_PATH: "/rpc"
		});
		expect(opts).toEqual({ port: 8080, host: "0.0.0.0", path: "/rpc" });
	});

	it("prefixes a leading slash onto a bare path", () => {
		expect(resolveListenOptions({ SNC_MCP_HTTP_PATH: "mcp" }).path).toBe("/mcp");
	});

	it("rejects a non-numeric or out-of-range port and uses the default", () => {
		expect(resolveListenOptions({ SNC_MCP_HTTP_PORT: "not-a-port" }).port).toBe(
			DEFAULT_HTTP_PORT
		);
		expect(resolveListenOptions({ SNC_MCP_HTTP_PORT: "70000" }).port).toBe(DEFAULT_HTTP_PORT);
		expect(resolveListenOptions({ SNC_MCP_HTTP_PORT: "-1" }).port).toBe(DEFAULT_HTTP_PORT);
	});

	it("allows port 0 so tests can bind an ephemeral port", () => {
		expect(resolveListenOptions({ SNC_MCP_HTTP_PORT: "0" }).port).toBe(0);
	});

	it("treats a blank host as unset", () => {
		expect(resolveListenOptions({ SNC_MCP_HTTP_HOST: "   " }).host).toBe(DEFAULT_HTTP_HOST);
	});

	it("does not accept a partially numeric port", () => {
		expect(resolveListenOptions({ SNC_MCP_HTTP_PORT: "123garbage" }).port).toBe(
			DEFAULT_HTTP_PORT
		);
	});
});

describe("HTTP lifecycle regression", () => {
	it("returns a listener handle instead of owning process signal handlers", async () => {
		vi.stubEnv("SNC_MCP_HTTP_PORT", "0");
		vi.stubEnv("SNC_MCP_HTTP_AUTH_TOKEN", "test-only-http-token-0123456789abcdef");
		const output = vi.spyOn(console, "error").mockImplementation(() => {});
		const before = new Set(process.listeners("SIGTERM"));
		const result = await startHttpServer(
			() => new Server({ name: "http-test", version: "1" }),
			vi.fn()
		);
		try {
			expect(result).toEqual({ url: expect.any(String), close: expect.any(Function) });
			expect(process.listeners("SIGTERM")).toEqual([...before]);
		} finally {
			await result.close();
			output.mockRestore();
			vi.unstubAllEnvs();
		}
	});
});
