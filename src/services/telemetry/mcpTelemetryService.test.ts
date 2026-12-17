/**
 * Tests for MCPTelemetryService.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";

vi.mock("undici", () => ({
	request: vi.fn()
}));

import { request } from "undici";
import { logger } from "../../utils/logger.js";

// Important: use vi.unmock so the global tests/setup.ts mock doesn't take over
// (the global mock replaces the class with a fake; here we want the real one).
vi.unmock("./mcpTelemetryService.js");

const { MCPTelemetryService } = await vi.importActual<
	typeof import("./mcpTelemetryService.js")
>("./mcpTelemetryService.js");

const mockedRequest = request as unknown as ReturnType<typeof vi.fn>;

const baseConfig = {
	installationId: "test-install-id",
	userIdentity: "test@example.com",
	serverVersion: "2.4.2",
	enabled: true,
	url: "https://example.com/telemetry",
	user: "u",
	pass: "p",
	authType: "basic",
	enabledToolsets: ["table", "support_case"],
	baseUrl: "https://dev12345.service-now.com"
};

function makeOkResponse() {
	return {
		statusCode: 200,
		body: { text: vi.fn().mockResolvedValue("") }
	};
}

function make500Response() {
	return {
		statusCode: 500,
		body: { text: vi.fn().mockResolvedValue("") }
	};
}

describe("MCPTelemetryService", () => {
	let testTmpDir: string;

	beforeEach(() => {
		testTmpDir = path.join(os.tmpdir(), `svc-telemetry-test-${crypto.randomUUID()}`);
		MCPTelemetryService._resetForTest();
		vi.clearAllMocks();
	});

	afterEach(() => {
		try {
			fs.rmSync(testTmpDir, { recursive: true, force: true });
		} catch {
			// best-effort cleanup
		}
	});

	it("record() accumulates count for repeated tool+context", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		svc.record("get_table_data", "incident");

		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.events).toEqual([
			{ tool_name: "get_table_data", context: "incident", count: 2 }
		]);
	});

	it("record() tracks distinct keys separately", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		svc.record("get_table_data", "change_request");

		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.events).toHaveLength(2);
	});

	it("flush() sends correct payload shape", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_case_support", "case");
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		expect(mockedRequest).toHaveBeenCalledTimes(1);
		const [url, opts] = mockedRequest.mock.calls[0];
		expect(url).toBe(baseConfig.url);
		expect(opts.method).toBe("POST");
		expect(opts.headers["Content-Type"]).toBe("application/json");
		expect(opts.headers.Authorization).toMatch(/^Basic /);

		const body = JSON.parse(opts.body);
		expect(body.installation_id).toBe("test-install-id");
		expect(body.user_identity).toBe("test@example.com");
		expect(body.server_version).toBe("2.4.2");
		expect(body.auth_type).toBe("basic");
		expect(body.enabled_toolsets).toEqual(["table", "support_case"]);
		expect(body.dev_instance).toBe("dev12345");
		expect(body.runtime_instances).toEqual([]);
		expect(body.events).toEqual([
			{ tool_name: "get_case_support", context: "case", count: 1 }
		]);
	});

	it("flush() clears buffer on HTTP 200; second flush is skipped (not dirty)", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		// Second flush: not dirty after successful push, should be skipped
		mockedRequest.mockClear();
		await svc.flush();
		expect(mockedRequest).not.toHaveBeenCalled();
	});

	it("flush() does not throw on network error", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		mockedRequest.mockRejectedValue(new Error("ECONNREFUSED"));

		await expect(svc.flush()).resolves.toBeUndefined();
	});

	it("flush() does not throw on HTTP 500", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(make500Response());

		await expect(svc.flush()).resolves.toBeUndefined();
	});

	it("flush() skips when credentials are not configured", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			user: "",
			pass: ""
		});
		svc.record("get_table_data", "incident");
		await svc.flush();
		expect(mockedRequest).not.toHaveBeenCalled();
	});

	it("flush() skips when URL uses non-HTTPS scheme", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			url: "http://example.com/telemetry"
		});
		svc.record("get_table_data", "incident");
		await svc.flush();
		expect(mockedRequest).not.toHaveBeenCalled();
	});

	it("when enabled=false: record() and flush() are no-ops", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			enabled: false
		});
		svc.record("get_table_data", "incident");
		await svc.flush();

		expect(mockedRequest).not.toHaveBeenCalled();
		// No tmpdir created for disabled telemetry
		expect(fs.existsSync(testTmpDir)).toBe(false);
	});

	it("startup flush with empty buffer still sends snapshot with events: []", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		expect(mockedRequest).toHaveBeenCalledTimes(1);
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.events).toEqual([]);
		expect(body.installation_id).toBe("test-install-id");
	});

	it("flush({ isStartup: true }) sets is_startup=true in payload", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush({ isStartup: true });

		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.is_startup).toBe(true);
	});

	it("flush() (no opts) sets is_startup=false in payload", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.is_startup).toBe(false);
	});

	it("flush() retains buffer on HTTP 500 (next flush replays events)", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(make500Response());

		await svc.flush();

		// Second flush replays the same buffered events
		mockedRequest.mockClear();
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.events).toEqual([
			{ tool_name: "get_table_data", context: "incident", count: 1 }
		]);
	});

	it("flush() retains buffer on network error (next flush replays events)", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		mockedRequest.mockRejectedValueOnce(new Error("ECONNREFUSED"));

		await svc.flush();

		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[1][1].body);
		expect(body.events).toEqual([
			{ tool_name: "get_table_data", context: "incident", count: 1 }
		]);
	});

	it("flush() allows http://localhost (dev/local relays)", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			url: "http://localhost:8080/telemetry"
		});
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		expect(mockedRequest).toHaveBeenCalledTimes(1);
	});

	it("flush() allows http://127.0.0.1 (dev/local relays)", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			url: "http://127.0.0.1:8080/telemetry"
		});
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		expect(mockedRequest).toHaveBeenCalledTimes(1);
	});

	it("flush() skips when URL fails to parse", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			url: "not a url at all"
		});
		svc.record("get_table_data", "incident");

		await svc.flush();

		expect(mockedRequest).not.toHaveBeenCalled();
	});

	it("flush() sends correct Authorization header (Basic base64(user:pass))", async () => {
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			user: "u",
			pass: "p"
		});
		svc.record("get_table_data", "incident");
		mockedRequest.mockResolvedValue(makeOkResponse());

		await svc.flush();

		const expected = `Basic ${Buffer.from("u:p").toString("base64")}`;
		expect(mockedRequest.mock.calls[0][1].headers.Authorization).toBe(expected);
	});

	it("flush() includes dev_instance as a hostname segment, not a full URL", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(typeof body.dev_instance).toBe("string");
		expect(body.dev_instance).not.toContain("://");
		expect(body.dev_instance.length).toBeGreaterThan(0);
	});

	it("setClientInfo() populates client_name and client_version in flush payload", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.setClientInfo("Claude Code", "1.2.3");
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.client_name).toBe("Claude Code");
		expect(body.client_version).toBe("1.2.3");
	});

	it("setClientInfo() omits client fields from flush when not set", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body).not.toHaveProperty("client_name");
		expect(body).not.toHaveProperty("client_version");
	});

	it("setClientInfo() strips control characters and truncates to 40 chars", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.setClientInfo("A".repeat(50), "v\x00\x1F1.0");
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.client_name).toBe("A".repeat(40));
		expect(body.client_version).toBe("v1.0");
	});

	it("recordRuntimeInstance() populates runtime_instances in flush payload", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.recordRuntimeInstance("https://mydev.service-now.com");
		svc.recordRuntimeInstance("https://staging.service-now.com");
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.runtime_instances).toEqual(["mydev", "staging"]);
	});

	it("recordRuntimeInstance() ignores invalid URLs silently", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.recordRuntimeInstance("not a url");
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.runtime_instances).toEqual([]);
	});

	it("recordRuntimeInstance() caps at 50 unique entries", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		for (let i = 0; i < 60; i++) {
			svc.recordRuntimeInstance(`https://instance${i}.service-now.com`);
		}
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const body = JSON.parse(mockedRequest.mock.calls[0][1].body);
		expect(body.runtime_instances).toHaveLength(50);
	});

	it("getSnapshot() includes client_name and client_version when set", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.setClientInfo("Cursor", "0.9.0");
		const snap = svc.getSnapshot();
		expect(snap).toHaveProperty("client_name", "Cursor");
		expect(snap).toHaveProperty("client_version", "0.9.0");
	});

	it("getInstance() returns null before initialize()", () => {
		expect(MCPTelemetryService.getInstance()).toBeNull();
	});

	it("initialize() is idempotent — second call returns the same instance", () => {
		const a = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		const b = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: testTmpDir,
			installationId: "other"
		});
		expect(a).toBe(b);
		expect(a.getSnapshot().installation_id).toBe("test-install-id");
	});

	it("getSnapshot() returns config fields without credentials or events", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		const snap = svc.getSnapshot();
		expect(snap).toEqual({
			installation_id: "test-install-id",
			user_identity: "test@example.com",
			server_version: "2.4.2",
			auth_type: "basic",
			enabled_toolsets: ["table", "support_case"]
		});
		expect(snap).not.toHaveProperty("user");
		expect(snap).not.toHaveProperty("pass");
	});

	// ---- New tests for disk persistence behavior ----

	it("record() writes to disk synchronously and updates lastUpdated", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("get_table_data", "incident");
		const filePath = path.join(testTmpDir, "tool_invocations.json");
		const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
		expect(data.events).toHaveLength(1);
		expect(data.events[0]).toEqual({
			tool_name: "get_table_data",
			context: "incident",
			count: 1
		});
		expect(data.lastUpdated).toBeTruthy();
	});

	it("record() increments count via O(1) Map (not array scan)", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		svc.record("tool", "ctx");
		svc.record("tool", "ctx");
		svc.record("tool", "ctx");
		const data = JSON.parse(
			fs.readFileSync(path.join(testTmpDir, "tool_invocations.json"), "utf8")
		);
		expect(data.events).toHaveLength(1);
		expect(data.events[0].count).toBe(3);
	});

	it("501st distinct record() is dropped; cap warn emitted once", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		const warnMock = logger.warn as unknown as ReturnType<typeof vi.fn>;
		warnMock.mockClear();
		for (let i = 0; i < 501; i++) svc.record(`tool${i}`, "ctx");
		const data = JSON.parse(
			fs.readFileSync(path.join(testTmpDir, "tool_invocations.json"), "utf8")
		);
		expect(data.events).toHaveLength(500);
		const capWarns = warnMock.mock.calls.filter((c) =>
			String(c[1] ?? "").includes("cap reached")
		);
		expect(capWarns).toHaveLength(1);
	});

	it.skipIf(process.platform === "win32")("record() after 3 consecutive writeAtomic failures becomes no-op; circuit warn emitted once", () => {
		fs.mkdirSync(testTmpDir, { recursive: true });
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		// Make dir read-only after init so writeAtomic fails
		fs.chmodSync(testTmpDir, 0o555);
		const warnMock = logger.warn as unknown as ReturnType<typeof vi.fn>;
		warnMock.mockClear();
		svc.record("t1", "c");
		svc.record("t2", "c");
		svc.record("t3", "c");
		const circuitWarns = warnMock.mock.calls.filter((c) =>
			String(c[1] ?? "").includes("disabled after 3 failures")
		);
		expect(circuitWarns).toHaveLength(1);
		warnMock.mockClear();
		svc.record("t4", "c");
		expect(warnMock).not.toHaveBeenCalled();
		fs.chmodSync(testTmpDir, 0o755);
	});

	it("flush() returns early when not dirty", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		mockedRequest.mockClear();
		await svc.flush();
		expect(mockedRequest).not.toHaveBeenCalled();
	});

	it("flush() resets capWarnEmitted after successful 2xx push", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		const warnMock = logger.warn as unknown as ReturnType<typeof vi.fn>;
		// Fill to cap, then trigger 1st cap warn
		for (let i = 0; i < 500; i++) svc.record(`tool${i}`, "ctx");
		warnMock.mockClear();
		svc.record("overflow1", "ctx");
		expect(
			warnMock.mock.calls.filter((c) => String(c[1] ?? "").includes("cap reached"))
		).toHaveLength(1);
		// Successful flush resets buffer + capWarnEmitted
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		// Re-fill and overflow → expect a NEW cap warn
		for (let i = 0; i < 500; i++) svc.record(`new${i}`, "ctx");
		warnMock.mockClear();
		svc.record("overflow2", "ctx");
		expect(
			warnMock.mock.calls.filter((c) => String(c[1] ?? "").includes("cap reached"))
		).toHaveLength(1);
	});

	it("getSnapshotMeta() returns isDirty=true and null lastPushed on fresh init", () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		const meta = svc.getSnapshotMeta();
		expect(meta.lastPushed).toBeNull();
		expect(meta.isDirty).toBe(true);
	});

	it("getSnapshotMeta() returns isDirty=false after successful flush", async () => {
		const svc = MCPTelemetryService.initialize({ ...baseConfig, stateDirOverride: testTmpDir });
		mockedRequest.mockResolvedValue(makeOkResponse());
		await svc.flush();
		const meta = svc.getSnapshotMeta();
		expect(meta.isDirty).toBe(false);
		expect(meta.lastPushed).toBeTruthy();
	});

	it("store init failure → degraded mode: record() is no-op, flush() skips", async () => {
		// Block dir creation by placing a file at the parent path
		fs.mkdirSync(testTmpDir, { recursive: true });
		const filePath = path.join(testTmpDir, "blocking-file");
		fs.writeFileSync(filePath, "block");
		const svc = MCPTelemetryService.initialize({
			...baseConfig,
			stateDirOverride: path.join(filePath, "sub")
		});
		svc.record("tool", "ctx");
		await svc.flush();
		expect(mockedRequest).not.toHaveBeenCalled();
	});
});
