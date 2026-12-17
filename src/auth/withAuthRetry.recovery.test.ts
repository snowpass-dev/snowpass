/**
 * Recovery-path tests for withAuthRetry: a 401 answered by the same credential
 * generation is recorded as a rejection through the extension server, and
 * exactly one browser re-authentication supplies the generation that retries.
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

vi.mock("./AuthService.js", () => ({
	AuthService: {
		getInstance: () => ({ getAuthHeaders: vi.fn().mockResolvedValue({}) })
	}
}));

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

import { withAuthRetry } from "./withAuthRetry.js";
import { AUTH_POLL_INTERVAL_MS, clearInstanceCredentialsCache, settleAcceptedEvidence } from "./instanceCredentials.js";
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
 * An in-memory stand-in for the companion's schema-v3 credential server. It
 * reproduces the transitions this recovery path depends on — a 401
 * verification clears both secrets and leaves a rejection tombstone, and
 * verification writes are conditional on the current generation — so tests can
 * assert the state the store actually ended up in instead of a queue of canned
 * responses.
 */
function createCredentialStore() {
	const state = {
		generationId: "gen-1",
		token: "tok1" as string | null,
		cookie: null as string | null,
		lastVerification: null as Verification | null,
		verifications: [] as { instanceUrl: string; generationId: string; statusCode: number }[],
		events: [] as string[],
		secretReads: 0,
		deletes: 0,
		/** Reject every verification write, as an unreachable store would. */
		verificationError: null as Error | null,
		/** Apply an unasked-for change on the Nth secret read (1-based). */
		mutateOnRead: null as (StoreChange & { read: number }) | null,
		/** Apply an unasked-for change just before the next verification write. */
		mutateBeforeVerify: null as StoreChange | null,
		captured: false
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
		const method = init?.method ?? "GET";
		if (url.includes("/companion/capture-intents")) {
			return jsonResponse({ success: true, instanceUrl: JSON.parse(String(init?.body)).instanceUrl, expiresAt: "2026-09-25T12:10:00.000Z" });
		}

		if (url.includes("/mcp/credentials/instance/verification")) {
			const body = JSON.parse(String(init?.body)) as {
				instanceUrl: string;
				generationId: string;
				statusCode: number;
			};
			state.verifications.push(body);
			state.events.push(`verify:${body.generationId}:${body.statusCode}`);
			if (state.mutateBeforeVerify) {
				mutate(state.mutateBeforeVerify);
				state.mutateBeforeVerify = null;
			}
			if (state.verificationError) {
				throw state.verificationError;
			}
			if (body.generationId !== state.generationId) {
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

		if (method === "DELETE") {
			state.deletes += 1;
			state.events.push("delete");
			return jsonResponse({ success: true });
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

	return { state, capture, fetchMock, openBrowserWrites };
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

describe("withAuthRetry — same-generation 401 recovery", () => {
	beforeEach(() => {
		clearInstanceCredentialsCache();
		mockExec.mockReset();
	});

	afterEach(() => {
		// A test that leaves a browser-auth poll pending would join the next
		// test's recovery through the module-level pending-flow map.
		vi.useRealTimers();
	});

	it("records the rejection, re-authenticates once, and retries with the new generation", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites();

		vi.useFakeTimers();
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		const response = await promise;

		expect(response.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");

		// Rejection for the generation that 401'd, then acceptance for the new one.
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-1", statusCode: 401 },
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 200 }
		]);
		expect(store.state.lastVerification).toEqual({
			result: "accepted",
			observedAt: OBSERVED_AT,
			statusCode: 200
		});
		expect(mockExec).toHaveBeenCalledOnce();
		expect(mockExec.mock.calls[0][0]).toContain(
			`https://t.service-now.com/login.do?sysparm_url=${encodeURIComponent(CAPTURE_PATH)}`
		);
	});

	it("never deletes credentials physically during recovery", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites();

		vi.useFakeTimers();
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		await promise;

		expect(store.state.deletes).toBe(0);
		expect(
			store.fetchMock.mock.calls.filter(
				(call) => (call[1] as { method?: string } | undefined)?.method === "DELETE"
			)
		).toHaveLength(0);
	});

	it("drains the 401 body before refreshing credentials and before retrying", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites();

		vi.useFakeTimers();
		const events = store.state.events;
		const responses = [makeResponse(401, events), makeResponse(200, events)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		await promise;

		// The initial resolve has to come first; the 401 body is drained before
		// the re-resolve, the rejection write, and the retry.
		const dumpedAt = events.indexOf("dump");
		expect(dumpedAt).toBe(1);
		expect(dumpedAt).toBeLessThan(events.indexOf("read", dumpedAt + 1));
		expect(dumpedAt).toBeLessThan(events.indexOf("verify:gen-1:401"));
	});

	it("stops recovery without opening a browser when the rejection cannot be persisted", async () => {
		const store = createCredentialStore();
		store.state.verificationError = new Error("ECONNREFUSED");
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));

		const fn = vi.fn().mockResolvedValue(makeResponse(401));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow(
			/Unable to report credential verification/
		);

		// Recovery stopped: no browser tab, no retry, no deletion, and the store
		// still holds the generation the instance refused — nothing claimed that
		// it had been removed.
		expect(mockExec).not.toHaveBeenCalled();
		expect(fn).toHaveBeenCalledOnce();
		expect(store.state.deletes).toBe(0);
		expect(store.state.token).toBe("tok1");
	});

	it("treats a new generation ID as fresher credentials even when the secret is identical", async () => {
		const store = createCredentialStore();
		// The step-1 re-resolve is handed a re-issued generation carrying the
		// same token the instance just refused.
		store.state.mutateOnRead = { read: 2, generationId: "gen-2" };
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));

		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const response = await withAuthRetry(INSTANCE, fn);

		expect(response.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(mockExec).not.toHaveBeenCalled();
		// No rejection: the refused generation is no longer current.
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 200 }
		]);
	});

	it("treats an unchanged generation ID as the same generation even when the secret differs", async () => {
		const store = createCredentialStore();
		// Same generation ID, rewritten secret: still the refused generation, so
		// the 401 is attributed to it rather than dismissed as fresher creds.
		store.state.mutateOnRead = { read: 2, token: "tok-rewritten" };
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites();

		vi.useFakeTimers();
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		await promise;

		await settleAcceptedEvidence();
		expect(store.state.verifications[0]).toEqual({
			instanceUrl: INSTANCE,
			generationId: "gen-1",
			statusCode: 401
		});
		expect(mockExec).toHaveBeenCalledOnce();
	});

	it("does not open a browser when a newer generation is already in the store", async () => {
		const store = createCredentialStore();
		// The extension mints a new generation between the 401 and the rejection
		// write, so the rejection lands on a superseded generation.
		store.state.mutateBeforeVerify = { token: "tok2", generationId: "gen-2" };
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));

		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const response = await withAuthRetry(INSTANCE, fn);

		expect(response.statusCode).toBe(200);
		expect(mockExec).not.toHaveBeenCalled();
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		await settleAcceptedEvidence();
		expect(store.state.verifications).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-1", statusCode: 401 },
			{ instanceUrl: INSTANCE, generationId: "gen-2", statusCode: 200 }
		]);
	});

	it("opens a single browser tab when concurrent 401s recover for the same instance", async () => {
		const store = createCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
		store.openBrowserWrites();

		vi.useFakeTimers();
		const first = [makeResponse(401), makeResponse(200)];
		const second = [makeResponse(401), makeResponse(200)];
		const fnA = vi.fn().mockImplementation(() => Promise.resolve(first.shift()));
		const fnB = vi.fn().mockImplementation(() => Promise.resolve(second.shift()));

		const promiseA = withAuthRetry(INSTANCE, fnA);
		const promiseB = withAuthRetry(INSTANCE, fnB);
		await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
		const [responseA, responseB] = await Promise.all([promiseA, promiseB]);

		expect(responseA.statusCode).toBe(200);
		expect(responseB.statusCode).toBe(200);
		expect(mockExec).toHaveBeenCalledOnce();
		const rejections = store.state.verifications.filter((v) => v.statusCode === 401);
		expect(rejections).toHaveLength(2);
		expect(rejections.every((v) => v.generationId === "gen-1")).toBe(true);
	});
});
