/**
 * withAuthRetry — same-generation 401 recovery details.
 *
 * Covers the second recovery step: the rejection record is mandatory, exactly
 * one interactive login may open, and generation IDs (never secret values)
 * decide what counts as fresher credentials.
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

vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

// Partial mock: recordVerification delegates to the real store but can be
// overridden per test to simulate an unwritable store.
vi.mock("@auth/localCredentialStore.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./localCredentialStore.js")>();
	return {
		...actual,
		recordVerification: vi.fn(actual.recordVerification)
	};
});

import { captureInstanceSession } from "@auth/browserLogin.js";
import { withAuthRetry } from "@auth/withAuthRetry.js";
import {
	clearInstanceCredentialsCache,
	listStoredInstances,
	peekInstanceCredentials,
	peekStoredInstanceStatus
} from "@auth/instanceCredentials.js";
import { recordVerification, resetMetadataCache } from "@auth/localCredentialStore.js";

const mockCapture = vi.mocked(captureInstanceSession);
const mockRecordVerification = vi.mocked(recordVerification);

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

const interactiveCalls = () => mockCapture.mock.calls.filter(([, o]) => o.interactive);

let stateDir: string;

beforeEach(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "snc-mcp-test-"));
	process.env.SNOWPASS_STATE_DIR = stateDir;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	mockCapture.mockReset();
	mockRecordVerification.mockClear();
	cfg.baseUrl = "";
	cfg.auth.type = "browser";
});

afterEach(() => {
	delete process.env.SNOWPASS_STATE_DIR;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("withAuthRetry — same-generation 401 recovery", () => {
	it("records the rejection, re-authenticates once, and retries with the new generation", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // resolve
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // silent re-capture: same generation
		mockCapture.mockResolvedValueOnce(null); // reauth silent attempt
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // the one interactive login
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("token-gen-2");
		expect(interactiveCalls()).toHaveLength(1);
		// The rejection of gen-1 was recorded before re-authentication...
		expect(mockRecordVerification).toHaveBeenCalledWith(INSTANCE, "gen-1", 401);
		// ...and the retry's 2xx recorded acceptance for gen-2.
		expect(mockRecordVerification).toHaveBeenCalledWith(INSTANCE, "gen-2", 200);
	});

	it("never deletes the origin from the store during recovery", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(null); // silent re-capture fails
		mockCapture.mockResolvedValueOnce(null); // reauth silent attempt fails
		mockCapture.mockRejectedValueOnce(new Error("browser_login_timeout: user never logged in"));
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(/browser_login_timeout/);

		// The rejection stayed visible: a tombstone with evidence, not a deletion.
		const all = await listStoredInstances();
		const report = all.find((i) => i.instanceUrl === INSTANCE);
		expect(report).toBeDefined();
		expect(report?.credentialPresent).toBe(false);
		expect(report?.lastVerification).toMatchObject({ result: "rejected", statusCode: 401 });
		expect((await peekInstanceCredentials(INSTANCE)).state).toBe("tombstone");
	});

	it("drains the 401 body before refreshing credentials and before retrying", async () => {
		const order: string[] = [];
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockImplementationOnce(async () => {
			order.push("refresh");
			return entry("gen-2");
		});

		const first = {
			statusCode: 401,
			body: { dump: vi.fn().mockImplementation(async () => order.push("drain")) },
			headers: {}
		} as never;
		const responses = [first, makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => {
			order.push("request");
			return Promise.resolve(responses.shift());
		});

		await withAuthRetry(INSTANCE, fn);

		expect(order).toEqual(["request", "drain", "refresh", "request"]);
	});

	it("stops recovery without opening a login window when the rejection cannot be persisted", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // silent re-capture, same generation
		mockRecordVerification.mockImplementationOnce(() => {
			throw new Error("metadata store unwritable");
		});
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("metadata store unwritable");

		expect(interactiveCalls()).toHaveLength(0);
		expect(fn).toHaveBeenCalledOnce();
	});

	it("treats a new generation ID as fresher credentials even when the secret is identical", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1", { token: "same", cookie: "same" }));
		mockCapture.mockResolvedValueOnce(entry("gen-2", { token: "same", cookie: "same" }));
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(interactiveCalls()).toHaveLength(0);
		// No rejection was recorded for either generation.
		expect(
			mockRecordVerification.mock.calls.filter(([, , status]) => status === 401)
		).toHaveLength(0);
	});

	it("treats an unchanged generation ID as the same generation even when the secret differs", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1", { token: "a" }));
		mockCapture.mockResolvedValueOnce(entry("gen-1", { token: "b" })); // same gen, new secret
		mockCapture.mockResolvedValueOnce(null);
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		await withAuthRetry(INSTANCE, fn);

		// Secrets never decide equality: the same generation went to step 2.
		expect(mockRecordVerification).toHaveBeenCalledWith(INSTANCE, "gen-1", 401);
		expect(interactiveCalls()).toHaveLength(1);
	});

	it("does not open a login window when a newer generation is already available", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		await withAuthRetry(INSTANCE, fn);

		expect(interactiveCalls()).toHaveLength(0);
	});

	it("opens a single login window when concurrent 401s recover for the same instance", async () => {
		let releaseInteractive!: (value: ReturnType<typeof entry>) => void;
		const interactive = new Promise<ReturnType<typeof entry>>((resolve) => {
			releaseInteractive = resolve;
		});
		let interactiveStarts = 0;
		mockCapture.mockImplementation(async (_origin, opts) => {
			if (opts.interactive) {
				interactiveStarts += 1;
				return interactive;
			}
			return null; // every silent attempt fails
		});
		// Seed one shared generation without a capture call.
		mockCapture.mockImplementationOnce(async () => entry("gen-1"));

		const makeFn = () => {
			const responses = [makeResponse(401), makeResponse(200)];
			return vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));
		};
		const fnA = makeFn();
		const fnB = makeFn();

		const a = withAuthRetry(INSTANCE, fnA);
		// First call resolves and caches gen-1; second reuses it.
		const b = withAuthRetry(INSTANCE, fnB);

		// Let both recoveries reach the interactive flow, then release it once.
		for (let i = 0; i < 20; i += 1) await Promise.resolve();
		releaseInteractive(entry("gen-2"));

		const [ra, rb] = await Promise.all([a, b]);
		expect(ra.statusCode).toBe(200);
		expect(rb.statusCode).toBe(200);
		expect(interactiveStarts).toBe(1);
	});
});
