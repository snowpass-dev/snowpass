/**
 * withAuthRetry — terminal 401 on the retried generation.
 *
 * The one permitted retry was refused too: recovery ends with a stable
 * `credential_rejected` reason, classed by where the retried generation came
 * from, and the refusal stays visible in the store.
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

vi.mock("@auth/localCredentialStore.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./localCredentialStore.js")>();
	return {
		...actual,
		recordVerification: vi.fn(actual.recordVerification)
	};
});

import { captureInstanceSession } from "@auth/browserLogin.js";
import { CredentialRejectedError, withAuthRetry } from "@auth/withAuthRetry.js";
import {
	clearInstanceCredentialsCache,
	listStoredInstances,
	peekInstanceCredentials
} from "@auth/instanceCredentials.js";
import {
	putSecret,
	recordVerification,
	resetMetadataCache
} from "@auth/localCredentialStore.js";

const mockCapture = vi.mocked(captureInstanceSession);
const mockRecordVerification = vi.mocked(recordVerification);

const INSTANCE = "https://t.service-now.com";

function entry(generationId: string) {
	return {
		instanceUrl: INSTANCE,
		token: `token-${generationId}`,
		cookie: `JSESSIONID=${generationId}`,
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

describe("withAuthRetry — terminal 401 on the retried generation", () => {
	it("retries a changed generation exactly once, then stops with credential_rejected (stale)", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // silent re-capture, new generation
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		const failure = await withAuthRetry(INSTANCE, fn).then(
			() => {
				throw new Error("expected rejection");
			},
			(error) => error as CredentialRejectedError
		);

		expect(failure).toBeInstanceOf(CredentialRejectedError);
		expect(failure.code).toBe("credential_rejected");
		expect(failure.refusal).toBe("stale");
		expect(failure.message).toContain("reauthenticate_instance");
		expect(fn).toHaveBeenCalledTimes(2);
		expect(interactiveCalls()).toHaveLength(0);
		// The retried generation was tombstoned.
		expect(mockRecordVerification).toHaveBeenCalledWith(INSTANCE, "gen-2", 401);
		expect((await peekInstanceCredentials(INSTANCE)).state).toBe("tombstone");
	});

	it("records accepted evidence and returns the response when the retry succeeds", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const responses = [makeResponse(401), makeResponse(201)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(201);
		expect(mockRecordVerification).toHaveBeenCalledWith(INSTANCE, "gen-2", 201);
		expect((await peekInstanceCredentials(INSTANCE)).state).toBe("present");
	});

	it("tombstones a browser-captured generation and opens no second login window", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1")); // resolve
		mockCapture.mockResolvedValueOnce(null); // silent re-capture fails
		mockCapture.mockResolvedValueOnce(null); // reauth silent attempt fails
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // the one interactive login
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		const failure = await withAuthRetry(INSTANCE, fn).then(
			() => {
				throw new Error("expected rejection");
			},
			(error) => error as CredentialRejectedError
		);

		expect(failure.code).toBe("credential_rejected");
		expect(failure.refusal).toBe("fresh_capture");
		expect(interactiveCalls()).toHaveLength(1);
		expect((await peekInstanceCredentials(INSTANCE)).state).toBe("tombstone");
	});

	it("classes a refused browser capture as fresh_capture and does not advise logging in again", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(null);
		mockCapture.mockResolvedValueOnce(null);
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		const failure = await withAuthRetry(INSTANCE, fn).then(
			() => {
				throw new Error("expected rejection");
			},
			(error) => error as CredentialRejectedError
		);

		expect(failure.refusal).toBe("fresh_capture");
		expect(failure.message).toContain("unlikely to help");
		expect(failure.message).not.toContain("reauthenticate_instance before retrying");
	});

	it("drains the rejected retry's body before recording the rejection", async () => {
		const order: string[] = [];
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		mockRecordVerification.mockImplementationOnce((origin, generationId, statusCode) => {
			order.push(`record:${generationId}:${statusCode}`);
			return "recorded";
		});

		const retryResponse = {
			statusCode: 401,
			body: { dump: vi.fn().mockImplementation(async () => order.push("drain-retry")) },
			headers: {}
		} as never;
		const responses = [makeResponse(401), retryResponse];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(/credential_rejected/);

		expect(order).toEqual(["drain-retry", "record:gen-2:401"]);
		mockRecordVerification.mockClear();
	});

	it("leaves credentials stored after the retry began untouched when the rejection is stale", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));

		const fn = vi.fn().mockImplementation(async (ctx: { generationId?: string }) => {
			if (ctx.generationId === "gen-2") {
				// A newer capture lands while the retry is in flight.
				putSecret(entry("gen-3"));
			}
			return makeResponse(401);
		});

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(/credential_rejected/);

		// The conditional write left gen-3 alone: still present, no tombstone.
		const peek = await peekInstanceCredentials(INSTANCE);
		expect(peek.state).toBe("present");
		expect(peek.entry?.generationId).toBe("gen-3");
	});

	it("fails safely when the rejected retry's rejection cannot be persisted", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		mockRecordVerification.mockImplementationOnce(() => {
			throw new Error("metadata store unwritable");
		});
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("metadata store unwritable");
		expect(interactiveCalls()).toHaveLength(0);
	});

	it("serializes the terminal failure as a stable credential_rejected reason", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		const failure = await withAuthRetry(INSTANCE, fn).then(
			() => {
				throw new Error("expected rejection");
			},
			(error) => error as CredentialRejectedError
		);

		expect(String(failure)).toContain("credential_rejected");
		expect(failure.message.startsWith("credential_rejected:")).toBe(true);
	});

	it("leaves the tombstoned generation visible to a later list_instances call", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(/credential_rejected/);

		const all = await listStoredInstances();
		const report = all.find((i) => i.instanceUrl === INSTANCE);
		expect(report).toMatchObject({
			credentialPresent: false,
			lastVerification: { result: "rejected", statusCode: 401 }
		});
	});
});
