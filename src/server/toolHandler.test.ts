/**
 * Tool dispatch against a fake two-tool registry.
 *
 * The real registry's contents are checked in toolsets/registry.test.ts, and
 * the full MCP round trip in server/mcpInterface.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { record, recordRuntimeInstance } = vi.hoisted(() => ({
	record: vi.fn(),
	recordRuntimeInstance: vi.fn()
}));

vi.mock("../services/telemetry/index.js", () => ({
	MCPTelemetryService: { getInstance: () => ({ record, recordRuntimeInstance }) }
}));
vi.mock("../utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	getErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e))
}));
vi.mock("../utils/audit.js", () => ({
	appendAudit: vi.fn(async () => undefined),
	hashPayload: vi.fn((payload: unknown) =>
		payload === undefined ? undefined : "hash-of-payload"
	)
}));

import { setupRequestHandlers } from "./toolHandler.js";
import { createToolRegistry, toolAvailability } from "../toolsets/index.js";
import { defineTool, type Toolset } from "../toolsets/types.js";
import { appendAudit, hashPayload } from "../utils/audit.js";

const echo = vi.fn(async (args: Record<string, unknown>) => ({
	content: [{ type: "text", text: JSON.stringify(args) }]
}));
const summarize = vi.fn(async () => ({ content: [{ type: "text", text: "summary" }] }));
const write = vi.fn(async () => ({ content: [{ type: "text", text: "written" }] }));

const FAKE_TOOLSETS: Toolset[] = [
	{
		id: "on",
		description: "enabled",
		defaultEnabled: true,
		tools: [
			defineTool({
				definition: { name: "echo", inputSchema: { type: "object" } },
				handle: echo,
				telemetry: { kind: "table", arg: "table" }
			})
		]
	},
	{
		id: "off",
		description: "disabled",
		defaultEnabled: false,
		tools: [
			defineTool({
				definition: { name: "summarize", inputSchema: { type: "object" } },
				handle: summarize,
				telemetry: { kind: "fixed", key: "case" },
				requiresSampling: true
			})
		]
	},
	{
		id: "writes",
		description: "mutating",
		defaultEnabled: false,
		tools: [
			defineTool({
				definition: { name: "write", inputSchema: { type: "object" } },
				handle: write,
				telemetry: { kind: "table", arg: "table" },
				mutates: true,
				writeTable: "incident"
			})
		]
	}
];

const enabled = new Set(["on"]);
const registry = createToolRegistry(FAKE_TOOLSETS, (id) => enabled.has(id));

type Handler = (request: any) => Promise<any>;

function makeServer(
	capabilities: Record<string, unknown> | undefined,
	registryToServe = registry
) {
	const handlers = new Map<string, Handler>();
	const server = {
		setRequestHandler: (method: string, handler: Handler) => handlers.set(method, handler),
		getClientCapabilities: () => capabilities
	};
	setupRequestHandlers(server as any, registryToServe);
	return {
		server,
		list: () => handlers.get("tools/list")!({ method: "tools/list" }),
		call: (name: string, args?: Record<string, unknown>) =>
			handlers.get("tools/call")!({ method: "tools/call", params: { name, arguments: args } })
	};
}

function text(result: any): string {
	return result.content[0].text;
}

describe("setupRequestHandlers", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		enabled.clear();
		enabled.add("on");
	});

	it("lists the registry's tools for this session's client", async () => {
		expect((await makeServer({}).list()).tools.map((t: any) => t.name)).toEqual(["echo"]);

		enabled.add("off");
		const sampling = makeServer({ sampling: {} });
		expect((await sampling.list()).tools.map((t: any) => t.name)).toEqual(["echo", "summarize"]);
	});

	it("dispatches to the handler with the call's args and the session context", async () => {
		const capabilities = { elicitation: {} };
		const { server, call } = makeServer(capabilities);

		const result = await call("echo", { table: "incident" });

		expect(text(result)).toBe('{"table":"incident"}');
		expect(echo).toHaveBeenCalledWith(
			{ table: "incident" },
			{ server, clientCapabilities: capabilities }
		);
	});

	it("passes an empty object when the call has no arguments", async () => {
		await makeServer({}).call("echo");
		expect(echo).toHaveBeenCalledWith({}, expect.anything());
	});

	it("records telemetry with the tool's context key and the runtime instance", async () => {
		await makeServer({}).call("echo", {
			table: "incident",
			instanceUrl: "https://dev.service-now.com"
		});

		expect(record).toHaveBeenCalledWith("echo", "incident");
		expect(recordRuntimeInstance).toHaveBeenCalledWith("https://dev.service-now.com");
	});

	it("answers an unknown name without dispatching or recording", async () => {
		const result = await makeServer({}).call("nope");

		expect(result.isError).toBe(true);
		expect(text(result)).toBe("Error: Unknown tool: nope");
		expect(record).not.toHaveBeenCalled();
	});

	it("names the toolset to enable for a disabled tool", async () => {
		const result = await makeServer({ sampling: {} }).call("summarize");

		expect(result.isError).toBe(true);
		expect(text(result)).toBe(
			'Error: Tool "summarize" belongs to a disabled toolset (off), enable it via SNOWPASS_TOOLSETS'
		);
		expect(summarize).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
	});

	it("treats a sampling-dependent tool as unknown to a client that cannot sample", async () => {
		enabled.add("off");
		const result = await makeServer({}).call("summarize");

		expect(text(result)).toBe("Error: Unknown tool: summarize");
		expect(summarize).not.toHaveBeenCalled();
	});

	it("turns a handler that throws into an error result", async () => {
		echo.mockRejectedValueOnce(new Error("boom"));
		const result = await makeServer({}).call("echo", {});

		expect(result.isError).toBe(true);
		expect(text(result)).toBe("Error: boom");
		expect(record).toHaveBeenCalledWith("echo", "_");
	});
});

describe("write audit", () => {
	const originalWrite = process.env.SNOWPASS_WRITE_ENABLED;

	beforeEach(() => {
		vi.clearAllMocks();
		enabled.clear();
		enabled.add("on");
		enabled.add("writes");
		delete process.env.SNOWPASS_WRITE_ENABLED;
	});

	afterEach(() => {
		if (originalWrite === undefined) {
			delete process.env.SNOWPASS_WRITE_ENABLED;
		} else {
			process.env.SNOWPASS_WRITE_ENABLED = originalWrite;
		}
	});

	it("records an ok entry with a payload hash for a mutating call", async () => {
		const result = await makeServer({}).call("write", {
			table: "incident",
			sys_id: "abc123",
			data: { state: "2" }
		});

		expect(text(result)).toBe("written");
		expect(hashPayload).toHaveBeenCalledWith({ state: "2" });
		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				tool: "write",
				table: "incident",
				sysId: "abc123",
				fields: ["state"],
				payloadHash: "hash-of-payload",
				result: "ok"
			})
		);
	});

	it("records an error entry when a mutating handler throws", async () => {
		write.mockRejectedValueOnce(new Error("poke failed"));

		const result = await makeServer({}).call("write", { data: { state: "2" } });

		expect(result.isError).toBe(true);
		expect(text(result)).toBe("Error: poke failed");
		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({ tool: "write", result: "error" })
		);
	});

	it("records an error entry when a mutating handler returns an error result", async () => {
		write.mockResolvedValueOnce({
			content: [{ type: "text", text: "Error: no" }],
			isError: true
		});

		await makeServer({}).call("write", { data: { state: "2" } });

		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({ tool: "write", result: "error" })
		);
	});

	it("audits nothing for a read-only tool", async () => {
		await makeServer({}).call("echo", { table: "incident" });

		expect(appendAudit).not.toHaveBeenCalled();
		expect(hashPayload).not.toHaveBeenCalled();
	});

	it("blocks a mutating call whose tool the registry refuses, and audits it", async () => {
		process.env.SNOWPASS_WRITE_ENABLED = "false";
		const gated = createToolRegistry(FAKE_TOOLSETS, (id) => enabled.has(id), toolAvailability);

		const result = await makeServer({}, gated).call("write", { table: "incident" });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain("SNOWPASS_WRITE_ENABLED");
		expect(write).not.toHaveBeenCalled();
		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({ tool: "write", table: "incident", result: "blocked" })
		);
	});

	it("blocks a mutating call at the guard when the tool is still listed", async () => {
		process.env.SNOWPASS_WRITE_ENABLED = "false";

		const result = await makeServer({}).call("write", { data: { state: "2" } });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain("SNOWPASS_WRITE_ENABLED");
		expect(write).not.toHaveBeenCalled();
		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({
				tool: "write",
				fields: ["state"],
				result: "blocked",
				reason: "write_disabled"
			})
		);
	});

	it("records the called instance on a blocked entry", async () => {
		process.env.SNOWPASS_WRITE_ENABLED = "false";

		await makeServer({}).call("write", { instanceUrl: "https://dev.service-now.com" });

		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({ instance: "https://dev.service-now.com", result: "blocked" })
		);
	});
});

describe("read-only mode", () => {
	const originalWrite = process.env.SNOWPASS_WRITE_ENABLED;

	beforeEach(() => {
		vi.clearAllMocks();
		enabled.clear();
		enabled.add("on");
		enabled.add("writes");
		process.env.SNOWPASS_WRITE_ENABLED = "false";
	});

	afterEach(() => {
		if (originalWrite === undefined) {
			delete process.env.SNOWPASS_WRITE_ENABLED;
		} else {
			process.env.SNOWPASS_WRITE_ENABLED = originalWrite;
		}
	});

	it("lists only read-only tools", async () => {
		const gated = createToolRegistry(FAKE_TOOLSETS, (id) => enabled.has(id), toolAvailability);

		const { tools } = await makeServer({}, gated).list();

		expect(tools.map((tool: any) => tool.name)).toEqual(["echo"]);
	});

	it("refuses a write call with the setting that disabled it", async () => {
		const gated = createToolRegistry(FAKE_TOOLSETS, (id) => enabled.has(id), toolAvailability);

		const result = await makeServer({}, gated).call("write", {
			table: "incident",
			data: { state: "2" }
		});

		expect(result.isError).toBe(true);
		expect(text(result)).toContain("SNOWPASS_WRITE_ENABLED");
		expect(write).not.toHaveBeenCalled();
	});

	it("audits the refused write as blocked", async () => {
		const gated = createToolRegistry(FAKE_TOOLSETS, (id) => enabled.has(id), toolAvailability);

		await makeServer({}, gated).call("write", { table: "incident", data: { state: "2" } });

		expect(appendAudit).toHaveBeenCalledWith(
			expect.objectContaining({ tool: "write", table: "incident", result: "blocked" })
		);
	});
});
