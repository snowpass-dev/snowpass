/**
 * Unit tests for withAuthRetry.ts — the 401 auto-retry wrapper.
 *
 * The browser capture engine is mocked; the credential store is the real
 * in-memory + temp-dir metadata implementation, so assertions are made on
 * observable store state (tombstones, verification evidence), never on wire
 * traffic.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const cfg = vi.hoisted(() => ({
	baseUrl: "",
	auth: { type: "browser" as string }
}));

vi.mock("@config/index.js", () => ({ SNOWPASS_CONFIG: cfg }));

vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

const mockGetAuthHeaders = vi.fn();
vi.mock("@auth/AuthService.js", () => ({
	AuthService: {
		getInstance: () => ({ getAuthHeaders: mockGetAuthHeaders })
	}
}));

vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

import { captureInstanceSession } from "@auth/browserLogin.js";
import { withAuthRetry } from "@auth/withAuthRetry.js";
import {
	clearInstanceCredentialsCache,
	peekInstanceCredentials,
	peekStoredInstanceStatus
} from "@auth/instanceCredentials.js";
import { resetMetadataCache } from "@auth/localCredentialStore.js";

const mockCapture = vi.mocked(captureInstanceSession);

const INSTANCE = "https://t.service-now.com";

function entry(generationId: string, overrides: Partial<Record<"token" | "cookie", string>> = {}) {
	return {
		instanceUrl: INSTANCE,
		token: overrides.token ?? `token-${generationId}`,
		cookie: overrides.cookie ?? `JSESSIONID=${generationId}`,
		generationId,
		capturedAt: new Date().toISOString()
	};
}

function makeResponse(statusCode: number) {
	return {
		statusCode,
		body: { dump: vi.fn().mockResolvedValue(undefined) },
		headers: {}
	} as never;
}

let stateDir: string;

beforeEach(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "snc-mcp-test-"));
	process.env.SNOWPASS_STATE_DIR = stateDir;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	mockCapture.mockReset();
	mockGetAuthHeaders.mockReset();
	mockGetAuthHeaders.mockResolvedValue({ Authorization: "Basic AAA" });
	cfg.baseUrl = "";
	cfg.auth.type = "browser";
});

afterEach(() => {
	delete process.env.SNOWPASS_STATE_DIR;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("withAuthRetry", () => {
	it("returns response unchanged on success (no retry)", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		const fn = vi.fn().mockResolvedValue(makeResponse(200));
		const r = await withAuthRetry(INSTANCE, fn);
		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledOnce();
		expect(mockCapture).toHaveBeenCalledTimes(1);
	});

	it("reports accepted evidence after a final named-instance 2xx", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		const fn = vi.fn().mockResolvedValue(makeResponse(200));

		await withAuthRetry(INSTANCE, fn);

		const status = await peekStoredInstanceStatus(INSTANCE);
		expect(status?.lastVerification).toMatchObject({ result: "accepted", statusCode: 200 });
	});

	it("does not report accepted evidence for a non-2xx ServiceNow response", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		const fn = vi.fn().mockResolvedValue(makeResponse(403));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(403); // not a credential problem — no retry
		expect(fn).toHaveBeenCalledOnce();
		const status = await peekStoredInstanceStatus(INSTANCE);
		expect(status?.lastVerification).toBeNull();
	});

	it("does not report accepted evidence when the ServiceNow transport fails", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		const fn = vi.fn().mockRejectedValue(new Error("ServiceNow unavailable"));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("ServiceNow unavailable");
		const status = await peekStoredInstanceStatus(INSTANCE);
		expect(status?.lastVerification).toBeNull();
	});

	it("returns 401 unchanged when no instanceUrl is provided and startup auth is basic", async () => {
		cfg.auth.type = "basic";
		cfg.baseUrl = "https://startup.service-now.com";
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		const r = await withAuthRetry(undefined, fn);

		expect(r.statusCode).toBe(401);
		expect(fn).toHaveBeenCalledOnce();
		expect(mockGetAuthHeaders).toHaveBeenCalledOnce();
		expect(mockCapture).not.toHaveBeenCalled();
	});

	it("routes an instanceUrl-less call through the capture store when startup auth is browser", async () => {
		cfg.auth.type = "browser";
		cfg.baseUrl = INSTANCE;
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		// 401 → silent re-capture gives a NEW generation → one retry succeeds.
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(undefined, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("token-gen-2");
		expect(mockGetAuthHeaders).not.toHaveBeenCalled();
	});

	it("errors with guidance when no instanceUrl is given and no SNOWPASS_BASE_URL is configured", async () => {
		cfg.auth.type = "browser";
		cfg.baseUrl = "";
		const fn = vi.fn();
		await expect(withAuthRetry(undefined, fn)).rejects.toThrow(/instanceUrl/);
		expect(fn).not.toHaveBeenCalled();
	});

	it("on 401: a fresher silent capture is retried and no rejection is recorded", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // silent re-capture
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("token-gen-2");
		// Both captures were silent — no login window.
		expect(mockCapture.mock.calls.every(([, opts]) => opts.interactive === false)).toBe(true);
		// No rejection was recorded: the entry is present with accepted evidence.
		expect((await peekInstanceCredentials(INSTANCE)).state).toBe("present");
		const status = await peekStoredInstanceStatus(INSTANCE);
		expect(status?.lastVerification).toMatchObject({ result: "accepted", statusCode: 200 });
	});

	it("on 401: records the rejection for the same generation and runs the interactive login", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // initial resolve
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // silent re-capture, same generation
		mockCapture.mockResolvedValueOnce(null); // reauth silent attempt fails
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // interactive login
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("token-gen-2");
		const interactiveCalls = mockCapture.mock.calls.filter(([, o]) => o.interactive);
		expect(interactiveCalls).toHaveLength(1);
		// The retry's 2xx recorded accepted evidence for the new generation.
		const status = await peekStoredInstanceStatus(INSTANCE);
		expect(status?.lastVerification).toMatchObject({ result: "accepted", statusCode: 200 });
	});

	it("drains the body of the first response before retrying", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));

		const firstResponse = makeResponse(401) as { body: { dump: ReturnType<typeof vi.fn> } };
		const responses = [firstResponse, makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		await withAuthRetry(INSTANCE, fn);

		expect(firstResponse.body.dump).toHaveBeenCalledOnce();
	});

	it("on 401: if the silent re-capture throws, records the rejection and falls through to the interactive login", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // initial resolve
		mockCapture.mockRejectedValueOnce(new Error("browser crashed")); // silent re-capture throws
		mockCapture.mockResolvedValueOnce(null); // reauth silent attempt fails
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // interactive login
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("token-gen-2");
	});
});
