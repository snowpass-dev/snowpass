/**
 * Terminal-recovery tests for withAuthRetry: the one permitted retry answers
 * 401 as well. The retried generation is tombstoned, no second browser flow
 * opens, and the caller receives a stable `credential_rejected` reason.
 */
import { CAPTURE_PATH } from "@auth/capturePath.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";

vi.mock("../config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "startup-user",
		password: "startup-password",
		auth: {
			type: "basic",
			companionPort: "9999"
		}
	}
}));

vi.mock("../utils/index.js", () => ({
	logger: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		debug: vi.fn()
	}
}));

// Only the response shaping is stubbed: handleListInstances is exercised for
// real so the post-401 status is read through the same seam callers use.
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

vi.mock("./AuthService.js", () => ({
	AuthService: {
		getInstance: () => ({ getAuthHeaders: vi.fn().mockResolvedValue({}) })
	}
}));

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

import { withAuthRetry, CredentialRejectedError } from "./withAuthRetry.js";
import { AUTH_POLL_INTERVAL_MS, clearInstanceCredentialsCache, settleAcceptedEvidence } from "./instanceCredentials.js";
import { handleListInstances } from "../tools/instance/list_instances.js";
import { openInBrowser } from "./openBrowser.js";

const mockExec = vi.mocked(openInBrowser);

const INSTANCE = "https://t.service-now.com";
const OBSERVED_AT = "2026-09-25T12:00:00.000Z";

type Verification = {
	result: "accepted" | "rejected";
	observedAt: string;
	statusCode: number;
};

/** A store-side change the MCP never asked for (a manual sync, say). */
interface StoreChange {
	token?: string;
	/** Omitted means the generation is kept and only the secret is rewritten. */
	generationId?: string;
}

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : "Error",
		json: async () => body
	};
}

/**
 * An in-memory stand-in for the companion's schema-v3 credential server, covering
 * the three operations this path uses: the named-instance secret read, the
 * conditional verification write, and the bulk status read. A 401 verification
 * clears both secrets and leaves a rejection tombstone; verification writes
 * against a superseded generation are a no-op, exactly as the real server does.
 */
function createCredentialStore() {
	const state = {
		generationId: "gen-1",
		token: "tok1" as string | null,
		cookie: null as string | null,
		lastVerification: null as Verification | null,
		verifications: [] as { instanceUrl: string; generationId: string; statusCode: number }[],
		/** Verification writes the store refused, superseded the generation. */
		staleRejections: 0,
		events: [] as string[],
		secretReads: 0,
		bulkReads: 0,
		captured: false,
		/** Thrown on the Nth verification write (1-based); others succeed. */
		verificationErrors: [] as (Error | null)[],
		/** Apply an unasked-for change on the Nth secret read (1-based). */
		mutateOnRead: null as (StoreChange & { read: number }) | null,
		/** Apply one unasked-for change just before each verification write. */
		mutateBeforeVerify: [] as StoreChange[]
	};

	function mutate(change: StoreChange): void {
		if (change.token !== undefined) state.token = change.token;
		if (change.generationId !== undefined) state.generationId = change.generationId;
		state.lastVerification = null;
	}

	/** What a completed browser authentication writes: a new generation. */
	function capture(token: string, generationId: string): void {
		if (state.captured) return;
		state.captured = true;
		mutate({ token, generationId });
	}

	const fetchMock = vi.fn(async (input: unknown, init?: { method?: string; body?: string }) => {
		const url = String(input);

		if (url.includes("/companion/capture-intents")) {
			return jsonResponse({
				success: true,
				instanceUrl: JSON.parse(String(init?.body)).instanceUrl,
				expiresAt: "2026-09-25T12:10:00.000Z"
			});
		}

		if (url.includes("/mcp/credentials/instances")) {
			state.bulkReads += 1;
			state.events.push("bulk");
			return jsonResponse({
				success: true,
				schemaVersion: 3,
				serverTime: OBSERVED_AT,
				instances: [
					{
						instanceUrl: INSTANCE,
						credentialPresent: !!(state.token || state.cookie),
						lastVerification: state.lastVerification
					}
				]
			});
		}

		if (url.includes("/mcp/credentials/instance/verification")) {
			const body = JSON.parse(String(init?.body)) as {
				instanceUrl: string;
				generationId: string;
				statusCode: number;
			};
			state.verifications.push(body);
			state.events.push(`verify:${body.generationId}:${body.statusCode}`);
			const pending = state.mutateBeforeVerify.shift();
			if (pending) mutate(pending);
			const failure = state.verificationErrors.shift();
			if (failure) throw failure;
			if (body.generationId !== state.generationId) {
				state.staleRejections += 1;
				return jsonResponse(
					{
						success: false,
						error: {
							code: "stale_generation",
							message: `Generation ${body.generationId} is no longer current; no change was applied.`
						}
					},
					409
				);
			}
			const rejected = body.statusCode === 401;
			if (rejected) {
				state.token = null;
				state.cookie = null;
			}
			state.lastVerification = {
				result: rejected ? "rejected" : "accepted",
				observedAt: OBSERVED_AT,
				statusCode: body.statusCode
			};
			return jsonResponse({
				success: true,
				schemaVersion: 3,
				instanceUrl: body.instanceUrl,
				generationId: body.generationId,
				lastVerification: state.lastVerification
			});
		}

		state.secretReads += 1;
		state.events.push("read");
		if (state.mutateOnRead && state.mutateOnRead.read === state.secretReads) {
			const { read: _read, ...change } = state.mutateOnRead;
			state.mutateOnRead = null;
			mutate(change);
		}
		return jsonResponse({
			success: true,
			schemaVersion: 3,
			instanceUrl: INSTANCE,
			generationId: state.generationId,
			token: state.token,
			cookie: state.cookie,
			lastVerification: state.lastVerification
		});
	});

	/** Wire a browser tab to the store the way the extension does. */
	function openBrowserWrites(token = "tok2", generationId = "gen-2"): void {
		mockExec.mockImplementation((() => {
			capture(token, generationId);
		}) as never);
	}

	return { state, capture, mutate, fetchMock, openBrowserWrites };
}

function makeResponse(statusCode: number, events?: string[]) {
	return {
		statusCode,
		body: {
			dump: vi.fn(async () => {
				events?.push("dump");
			})
		},
		headers: {}
	};
}

function toolPayload(result: { content: { text: string }[]; isError?: boolean }) {
	return JSON.parse(result.content[0].text);
}

/**
 * The store for the "the extension synced newer credentials" case: the first
 * secret read is the refused generation, the re-resolve after the 401 hands out
 * a new one. No browser tab is involved in reaching it.
 */
function externallySyncedStore() {
	const store = createCredentialStore();
	store.state.mutateOnRead = { read: 2, token: "tok2", generationId: "gen-2" };
	vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
	return store;
}

/** An action that answers `statusCodes` in order, one per attempt. */
function actionAnswering(
	statusCodes: number[],
	options: { events?: string[]; beforeAttempt?: (attempt: number) => void } = {}
) {
	const pending = statusCodes.map((statusCode) => makeResponse(statusCode, options.events));
	const issued: ReturnType<typeof makeResponse>[] = [];
	const fn = vi.fn().mockImplementation(() => {
		options.beforeAttempt?.(fn.mock.calls.length);
		const next = pending.shift();
		if (next) issued.push(next);
		return Promise.resolve(next);
	});
	return { fn, issued };
}

describe("withAuthRetry — terminal 401 on the retried generation", () => {
	beforeEach(() => {
		clearInstanceCredentialsCache();
		mockExec.mockReset();
	});

	afterEach(() => {
		// A test that leaves a browser-auth poll pending would join the next
		// test's recovery through the module-level pending-flow map.
		vi.useRealTimers();
	});

	it("retries a changed generation exactly once, then stops with credential_rejected", async () => {
		// The extension synced a new generation between the 401 and the
		// re-resolve — no browser tab involved.
		const store = externallySyncedStore();
		const { fn } = actionAnswering([401, 401]);

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(CredentialRejectedError);

		// One original attempt plus exactly one retry, and the retry used the
		// changed generation.
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[0][0].authHeaders["X-UserToken"]).toBe("tok1");
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		expect(mockExec).not.toHaveBeenCalled();
		// The rejected retry is attributed to the generation that answered 401.
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 401 }
		]);
	});

	it("records accepted evidence and returns the response when the retry succeeds", async () => {
		const store = externallySyncedStore();
		const { fn } = actionAnswering([401, 200]);

		const response = await withAuthRetry(INSTANCE, fn);

		expect(response.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 200 }
		]);
		expect(store.state.lastVerification).toEqual({
			result: "accepted",
			observedAt: OBSERVED_AT,
			statusCode: 200
		});
	});

	it("tombstones a browser-created generation and opens no second browser tab", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites("tok2", "gen-2");

		vi.useFakeTimers();
		const { fn } = actionAnswering([401, 401]);

		const promise = withAuthRetry(INSTANCE, fn);
		// Attach the assertion's handler before advancing: the flow can reject
		// during the poll tick, and an unattached rejection is an unhandled one.
		const outcome = promise.then(
			(response) => response,
			(error: unknown) => error
		);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);

		expect(await outcome).toBeInstanceOf(CredentialRejectedError);

		// One browser flow for the whole action, whatever the retry answered.
		expect(mockExec).toHaveBeenCalledOnce();
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-1", statusCode: 401 },
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 401 }
		]);
	});

	it("classes a refused browser capture as fresh_capture and does not advise logging in again", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites("tok2", "gen-2");

		vi.useFakeTimers();
		const { fn } = actionAnswering([401, 401]);

		const outcome = withAuthRetry(INSTANCE, fn).then(
			(response) => response,
			(error: unknown) => error
		);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		const error = await outcome;

		expect(error).toBeInstanceOf(CredentialRejectedError);
		expect((error as CredentialRejectedError).code).toBe("credential_rejected");
		expect((error as CredentialRejectedError).refusal).toBe("fresh_capture");
		const serialized = String(error);
		expect(serialized).toMatch(/^CredentialRejectedError: credential_rejected:/);
		expect(serialized).toContain("not stale");
		expect(serialized).toContain("SNC_AUTH_TYPE");
		// Another login is exactly what would fail again, so it is not offered.
		expect(serialized).not.toContain(CAPTURE_PATH);
		expect(serialized).not.toContain("tok2");
		expect(serialized).not.toContain("gen-2");
	});

	it("drains the rejected retry's body before recording the rejection", async () => {
		const store = externallySyncedStore();
		const events = store.state.events;
		const { fn, issued } = actionAnswering([401, 401], { events });

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(CredentialRejectedError);

		// Both bodies are released: the first 401's and the refused retry's.
		expect(issued).toHaveLength(2);
		for (const response of issued) {
			expect(response.body.dump).toHaveBeenCalledOnce();
		}
		// And the retry's socket is freed before the store is written to.
		expect(events.indexOf("dump")).toBeLessThan(events.indexOf("verify:gen-2:401"));
	});

	it("leaves credentials stored after the retry began untouched when the rejection is stale", async () => {
		const store = externallySyncedStore();

		// A new generation lands while the retry is in flight, so the rejection
		// for the retried generation is stale by the time it is written.
		const { fn } = actionAnswering([401, 401], {
			beforeAttempt: (attempt) => {
				if (attempt === 2) store.mutate({ token: "tok3", generationId: "gen-3" });
			}
		});

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(CredentialRejectedError);

		expect(store.state.staleRejections).toBe(1);
		// The store never cleared or replaced the newer generation.
		expect(store.state.generationId).toBe("gen-3");
		expect(store.state.token).toBe("tok3");
		expect(store.state.lastVerification).toBeNull();
	});

	it("fails safely when the rejected retry's rejection cannot be persisted", async () => {
		const store = externallySyncedStore();
		// The changed generation is the only one this action ever reports, so
		// the first verification write is the one that must fail.
		store.state.verificationErrors = [new Error("ECONNREFUSED")];
		const { fn } = actionAnswering([401, 401]);

		// The store failure propagates: no invalidation is claimed, and the
		// caller is not told the credential was rejected when we do not know.
		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(
			/Unable to report credential verification/
		);
		expect(store.state.token).toBe("tok2");
		expect(store.state.lastVerification).toBeNull();
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("serializes the terminal failure as a stable credential_rejected reason", async () => {
		externallySyncedStore();
		const { fn } = actionAnswering([401, 401]);

		const error = await withAuthRetry(INSTANCE, fn).catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(CredentialRejectedError);
		expect((error as CredentialRejectedError).code).toBe("credential_rejected");
		// The retried generation was already in the store, so it may simply
		// have expired too: a new login is still the advice.
		expect((error as CredentialRejectedError).refusal).toBe("stale");
		// The reason survives plain `Error: ${error}` tool serialization.
		const serialized = String(error);
		expect(serialized).toMatch(/^CredentialRejectedError: credential_rejected:/);
		expect(serialized).toContain(INSTANCE);
		expect(serialized).toContain("list_instances");
		expect(serialized).toContain(CAPTURE_PATH);
		// No credential material leaks through the failure path.
		expect(serialized).not.toContain("tok1");
		expect(serialized).not.toContain("tok2");
		expect(serialized).not.toContain("gen-2");
	});

	it("leaves the tombstoned generation visible to a later list_instances call", async () => {
		externallySyncedStore();
		const { fn } = actionAnswering([401, 401]);

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(CredentialRejectedError);

		const listed = toolPayload(await handleListInstances({}));
		expect(listed).toEqual({
			instances: [
				{
					instanceUrl: INSTANCE,
					credentialPresent: false,
					lastVerification: { result: "rejected", observedAt: OBSERVED_AT, statusCode: 401 },
					lastCapturedAt: null,
					userName: null
				}
			]
		});
	});

	it("does not touch the local store for startup-configured authentication", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		const { fn } = actionAnswering([401]);

		// The AuthService path has no generation to retry with, so its 401 is
		// surfaced unchanged rather than turned into a credential_rejected.
		const response = await withAuthRetry(undefined, fn);

		expect(response.statusCode).toBe(401);
		expect(fn).toHaveBeenCalledOnce();
		expect(store.fetchMock).not.toHaveBeenCalled();
		expect(mockExec).not.toHaveBeenCalled();
	});
});
