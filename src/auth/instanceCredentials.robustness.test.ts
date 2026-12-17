/**
 * instanceCredentials robustness, independent of the companion wire format:
 * the store client is mocked at its function boundary.
 *
 * - every action-path companion call carries a 5 s timeout;
 * - the browser-auth poll survives transient companion errors until its deadline;
 * - accepted evidence is debounced, off the response path, and never rejects;
 * - a forgotten (not_found) or superseded (stale_generation) entry drops the cache.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@config/index.js", () => ({
	SNC_CONFIG: { baseUrl: undefined, auth: { companionPort: "9999" } }
}));

vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

vi.mock("./companionClient.js", () => ({ registerCaptureIntent: vi.fn(async () => undefined) }));

vi.mock("./credentialStoreClient.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./credentialStoreClient.js")>();
	return {
		...actual,
		readInstanceSecret: vi.fn(),
		recordCredentialVerification: vi.fn(),
		listStoredInstances: vi.fn()
	};
});

import {
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	CredentialStoreUnavailableError,
	readInstanceSecret,
	listStoredInstances,
	recordCredentialVerification,
	type SecretReadResult
} from "./credentialStoreClient.js";
import { awaitRecapture } from "./credentialRecapture.js";
import {
	ACCEPTED_EVIDENCE_INTERVAL_MS,
	CACHE_TTL_MS,
	AUTH_POLL_INTERVAL_MS,
	AUTH_TIMEOUT_MS,
	COMPANION_REQUEST_TIMEOUT_MS,
	clearInstanceCredentialsCache,
	reauthenticateRejectedInstance,
	recordInstanceVerification,
	refreshInstanceContext,
	reportAcceptedEvidence,
	resolveInstanceContext,
	settleAcceptedEvidence
} from "./instanceCredentials.js";
import { openInBrowser } from "./openBrowser.js";
import { registerCaptureIntent } from "./companionClient.js";

const ORIGIN = "https://dev12345.service-now.com";
const read = vi.mocked(readInstanceSecret);
const record = vi.mocked(recordCredentialVerification);
const browser = vi.mocked(openInBrowser);
const intent = vi.mocked(registerCaptureIntent);

function present(generationId = "gen-1", token = `tok-${generationId}`): SecretReadResult {
	return {
		instanceUrl: ORIGIN,
		state: "present",
		entry: { instanceUrl: ORIGIN, generationId, token, cookie: null, lastVerification: null }
	} as unknown as SecretReadResult;
}

const missing = (): SecretReadResult => ({ instanceUrl: ORIGIN, state: "missing", entry: null });

const recorded = () =>
	({ kind: "recorded", update: {} }) as unknown as Awaited<
		ReturnType<typeof recordCredentialVerification>
	>;

beforeEach(() => {
	clearInstanceCredentialsCache();
	read.mockReset();
	record.mockReset();
	browser.mockClear();
	intent.mockClear();
});

afterEach(async () => {
	vi.useRealTimers();
	await settleAcceptedEvidence();
});

describe("per-request companion timeouts", () => {
	it("passes a 5 s timeout on resolve, refresh, re-authentication and evidence", async () => {
		expect(COMPANION_REQUEST_TIMEOUT_MS).toBe(5000);
		read.mockResolvedValue(present("gen-1"));
		record.mockResolvedValue(recorded());

		await resolveInstanceContext(ORIGIN);
		await refreshInstanceContext(ORIGIN);
		read.mockResolvedValue(present("gen-2"));
		await reauthenticateRejectedInstance(ORIGIN, "gen-1");
		await reportAcceptedEvidence(ORIGIN, "gen-2", 200);
		await recordInstanceVerification(ORIGIN, "gen-2", 401);

		for (const call of read.mock.calls) expect(call[1]).toMatchObject({ timeoutMs: 5000 });
		expect(record).toHaveBeenCalledTimes(2);
		for (const call of record.mock.calls) expect(call[3]).toMatchObject({ timeoutMs: 5000 });
	});
});

describe("browser-auth poll", () => {
	it("keeps polling through transient companion errors until the capture arrives", async () => {
		vi.useFakeTimers();
		read
			.mockResolvedValueOnce(missing())
			.mockRejectedValueOnce(new CredentialStoreUnavailableError("fetch failed"))
			.mockRejectedValueOnce(new CredentialStoreResponseError("unauthorized", "token swap"))
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(present("gen-9"));

		const pending = resolveInstanceContext(ORIGIN);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS * 5);
		const ctx = await pending;

		expect(ctx.generationId).toBe("gen-9");
		expect(browser).toHaveBeenCalledOnce();
		expect(read).toHaveBeenCalledTimes(5);
	});

	it("fails at once when the port is held by something that is not the companion", async () => {
		vi.useFakeTimers();
		read
			.mockResolvedValueOnce(missing())
			.mockRejectedValueOnce(new CredentialStoreResponseError("companion_untrusted", "squatter"));

		const pending = resolveInstanceContext(ORIGIN);
		const outcome = expect(pending).rejects.toThrow("squatter");
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS);
		await outcome;
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("throws the last companion error, not a login timeout, when no poll ever succeeded", async () => {
		vi.useFakeTimers();
		read
			.mockResolvedValueOnce(missing())
			.mockRejectedValue(new CredentialStoreUnavailableError("companion down"));

		const pending = resolveInstanceContext(ORIGIN);
		const outcome = expect(pending).rejects.toThrow("companion down");
		await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + AUTH_POLL_INTERVAL_MS);
		await outcome;
	});

	it("still reports the login timeout once a poll has succeeded", async () => {
		vi.useFakeTimers();
		read
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(missing())
			.mockRejectedValue(new CredentialStoreUnavailableError("companion down"));

		const pending = resolveInstanceContext(ORIGIN);
		const outcome = expect(pending).rejects.toThrow("Authentication timed out");
		await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + AUTH_POLL_INTERVAL_MS);
		await outcome;
	});
});

describe("capture intent", () => {
	it.each([
		["a missing origin", () => resolveInstanceContext(ORIGIN)],
		["a rejected generation", () => reauthenticateRejectedInstance(ORIGIN, "gen-1")]
	])("is registered for the origin right before the browser opens for %s", async (_label, start) => {
		vi.useFakeTimers();
		const order: string[] = [];
		intent.mockImplementationOnce(async () => {
			order.push("intent");
		});
		browser.mockImplementationOnce(async () => {
			order.push("browser");
		});
		read.mockResolvedValueOnce(missing()).mockResolvedValueOnce(present("gen-2"));

		const pending = start();
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS);
		await pending;

		expect(order).toEqual(["intent", "browser"]);
		expect(intent).toHaveBeenCalledWith(ORIGIN, { timeoutMs: 5000 });
	});
});

describe("accepted evidence", () => {
	it("is sent at most once per generation per interval, and again after it", async () => {
		vi.useFakeTimers();
		record.mockResolvedValue(recorded());

		await Promise.all([
			reportAcceptedEvidence(ORIGIN, "gen-1", 200),
			reportAcceptedEvidence(ORIGIN, "gen-1", 200),
			reportAcceptedEvidence(ORIGIN, "gen-1", 204)
		]);
		expect(record).toHaveBeenCalledTimes(1);

		await reportAcceptedEvidence(ORIGIN, "gen-2", 200);
		expect(record).toHaveBeenCalledTimes(2);

		vi.advanceTimersByTime(ACCEPTED_EVIDENCE_INTERVAL_MS);
		await reportAcceptedEvidence(ORIGIN, "gen-1", 200);
		expect(record).toHaveBeenCalledTimes(3);
	});

	it("never rejects, and a failed report lets the next success try again", async () => {
		record.mockRejectedValueOnce(new CredentialStoreUnavailableError("down"));
		await expect(reportAcceptedEvidence(ORIGIN, "gen-1", 200)).resolves.toBeUndefined();
		record.mockResolvedValueOnce(recorded());
		await reportAcceptedEvidence(ORIGIN, "gen-1", 200);
		expect(record).toHaveBeenCalledTimes(2);
	});

	it.each([
		["not_found (forgotten origin)", () => record.mockRejectedValueOnce(new CredentialStoreMissingError(ORIGIN))],
		["stale_generation (superseded)", () => record.mockResolvedValueOnce({ kind: "stale_generation" })]
	])("drops the cached credentials on %s", async (_label, answer) => {
		read.mockResolvedValue(present("gen-1"));
		await resolveInstanceContext(ORIGIN);
		await resolveInstanceContext(ORIGIN);
		expect(read).toHaveBeenCalledTimes(1);

		answer();
		await reportAcceptedEvidence(ORIGIN, "gen-1", 200);

		await resolveInstanceContext(ORIGIN);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("keeps a newer cached generation when an older one turns out stale", async () => {
		read.mockResolvedValue(present("gen-2"));
		await resolveInstanceContext(ORIGIN);
		record.mockResolvedValueOnce({ kind: "stale_generation" });
		await reportAcceptedEvidence(ORIGIN, "gen-1", 200);
		await resolveInstanceContext(ORIGIN);
		expect(read).toHaveBeenCalledTimes(1);
	});
});

describe("awaited verification", () => {
	it("drops the cache and rethrows when the store no longer holds the origin", async () => {
		read.mockResolvedValue(present("gen-1"));
		await resolveInstanceContext(ORIGIN);
		record.mockRejectedValueOnce(new CredentialStoreMissingError(ORIGIN));
		await expect(recordInstanceVerification(ORIGIN, "gen-1", 401)).rejects.toBeInstanceOf(
			CredentialStoreMissingError
		);
		await resolveInstanceContext(ORIGIN);
		expect(read).toHaveBeenCalledTimes(2);
	});
});

describe("re-authentication wait", () => {
	it("retries a transient read but stops at once for an untrusted responder", async () => {
		vi.useFakeTimers();
		vi.mocked(listStoredInstances)
			.mockRejectedValueOnce(new CredentialStoreUnavailableError("restarting"))
			.mockRejectedValueOnce(new CredentialStoreResponseError("companion_untrusted", "squatter"));
		const pending = awaitRecapture([{ instanceUrl: ORIGIN }], [], { pollIntervalMs: 10, waitTimeoutMs: 1000 });
		const outcome = expect(pending).rejects.toThrow("squatter");
		await vi.advanceTimersByTimeAsync(30);
		await outcome;
		expect(listStoredInstances).toHaveBeenCalledTimes(2);
	});
});

describe("positive cache lifetime", () => {
	it("re-reads the store within a minute, so a forget in another process is seen", async () => {
		expect(CACHE_TTL_MS).toBe(60_000);
		vi.useFakeTimers();
		read.mockResolvedValueOnce(present("gen-1"));
		await resolveInstanceContext(ORIGIN);
		vi.advanceTimersByTime(CACHE_TTL_MS - 1);
		await resolveInstanceContext(ORIGIN);
		expect(read).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(2);
		read.mockResolvedValueOnce(missing()).mockResolvedValueOnce(present("gen-2"));
		const pending = resolveInstanceContext(ORIGIN);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS);
		expect((await pending).generationId).toBe("gen-2");
		expect(read).toHaveBeenCalledTimes(3);
	});
});
