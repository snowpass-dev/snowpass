/**
 * Unit tests for withAuthRetry.ts — the 401 auto-retry wrapper.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";

const mockConfig = vi.hoisted(() => ({
	baseUrl: "https://test.service-now.com",
	username: "test-user" as string | undefined,
	password: "test-password" as string | undefined,
	auth: {
		type: "basic",
		companionPort: "9999"
	}
}));
vi.mock("../config/index.js", () => ({ SNC_CONFIG: mockConfig }));

vi.mock("../utils/index.js", () => ({
	logger: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		debug: vi.fn()
	}
}));

const mockGetAuthHeaders = vi.fn();
vi.mock("./AuthService.js", () => ({
	AuthService: {
		getInstance: () => ({ getAuthHeaders: mockGetAuthHeaders })
	}
}));

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

const mockFetch = vi.fn();
// Signed like the real companion; capture-intent registrations (made before
// every browser login) are answered here so the sequenced mocks below only
// see credential-store traffic.
vi.stubGlobal(
	"fetch",
	withCompanionProtocol(async (input: unknown, init?: { body?: string }) => {
		if (String(input).includes("/companion/capture-intents")) {
			return new Response(
				JSON.stringify({
					success: true,
					instanceUrl: JSON.parse(String(init?.body)).instanceUrl,
					expiresAt: "2026-09-25T12:10:00.000Z"
				}),
				{ status: 200, headers: { "content-type": "application/json" } }
			);
		}
		return mockFetch(input, init);
	})
);

import { withAuthRetry } from "./withAuthRetry.js";
import { clearInstanceCredentialsCache, settleAcceptedEvidence } from "./instanceCredentials.js";

const INSTANCE = "https://t.service-now.com";

function credentialResponse(
	token: string,
	cookie: string | null = null,
	generationId: string = `gen-${token}`
) {
	return {
		ok: true,
		status: 200,
		json: async () => ({
			success: true,
			schemaVersion: 3,
			instanceUrl: INSTANCE,
			generationId,
			token,
			cookie,
			lastVerification: null
		})
	};
}

/** A rejected generation: secrets cleared, tombstone left behind. */
function tombstoneResponse(generationId: string) {
	return {
		ok: true,
		status: 200,
		json: async () => ({
			success: true,
			schemaVersion: 3,
			instanceUrl: INSTANCE,
			generationId,
			token: null,
			cookie: null,
			lastVerification: {
				result: "rejected",
				observedAt: "2026-09-25T12:00:00.000Z",
				statusCode: 401
			}
		})
	};
}

function verificationResponse(generationId: string, statusCode: number) {
	return {
		ok: true,
		status: 200,
		statusText: "OK",
		json: async () => ({
			success: true,
			schemaVersion: 3,
			instanceUrl: INSTANCE,
			generationId,
			lastVerification: {
				result: statusCode === 401 ? "rejected" : "accepted",
				observedAt: "2026-09-25T12:00:00.000Z",
				statusCode
			}
		})
	};
}

function makeResponse(statusCode: number) {
	return {
		statusCode,
		body: { dump: vi.fn().mockResolvedValue(undefined) },
		headers: {}
	};
}

describe("withAuthRetry", () => {
	beforeEach(() => {
		clearInstanceCredentialsCache();
		mockFetch.mockReset();
		mockGetAuthHeaders.mockReset();
		mockGetAuthHeaders.mockResolvedValue({ Authorization: "Basic AAA" });
	});

	it("returns response unchanged on success (no retry)", async () => {
		mockFetch.mockResolvedValueOnce(credentialResponse("tok1"));
		const fn = vi.fn().mockResolvedValue(makeResponse(200));
		const r = await withAuthRetry(INSTANCE, fn);
		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledOnce();
	});

	it("reports accepted evidence after a final named-instance 2xx", async () => {
		mockFetch
			.mockResolvedValueOnce(credentialResponse("tok1"))
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				statusText: "OK",
				json: async () => ({
					success: true,
					schemaVersion: 3,
					instanceUrl: INSTANCE,
					generationId: "gen-tok1",
					lastVerification: {
						result: "accepted",
						observedAt: "2026-09-25T12:01:00.000Z",
						statusCode: 200
					}
				})
			});
		const fn = vi.fn().mockResolvedValue(makeResponse(200));

		await withAuthRetry(INSTANCE, fn);
		await settleAcceptedEvidence();

		const verificationCall = mockFetch.mock.calls.find((call) =>
			String(call[0]).includes("/mcp/credentials/instance/verification")
		);
		expect(verificationCall).toBeDefined();
		expect(verificationCall?.[1]).toMatchObject({
			method: "POST",
			body: JSON.stringify({
				instanceUrl: INSTANCE,
				generationId: "gen-tok1",
				statusCode: 200
			})
		});
	});

	it("does not report accepted evidence for a non-2xx ServiceNow response", async () => {
		mockFetch.mockResolvedValueOnce(credentialResponse("tok1"));
		const fn = vi.fn().mockResolvedValue(makeResponse(403));

		await withAuthRetry(INSTANCE, fn);

		expect(mockFetch).toHaveBeenCalledOnce();
		expect(
			mockFetch.mock.calls.some((call) =>
				String(call[0]).includes("/mcp/credentials/instance/verification")
			)
		).toBe(false);
	});

	it("does not report accepted evidence when the ServiceNow transport fails", async () => {
		mockFetch.mockResolvedValueOnce(credentialResponse("tok1"));
		const fn = vi.fn().mockRejectedValue(new Error("ServiceNow unavailable"));

		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("ServiceNow unavailable");
		expect(
			mockFetch.mock.calls.some((call) =>
				String(call[0]).includes("/mcp/credentials/instance/verification")
			)
		).toBe(false);
	});

	it("serves a default instance without credentials through its browser session, with recovery", async () => {
		mockConfig.baseUrl = INSTANCE;
		mockConfig.username = undefined;
		mockConfig.password = undefined;
		try {
			mockFetch
				.mockResolvedValueOnce(credentialResponse("tok1"))
				.mockResolvedValueOnce(credentialResponse("tok2"));
			const responses = [makeResponse(401), makeResponse(200)];
			const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

			const r = await withAuthRetry(undefined, fn);

			expect(r.statusCode).toBe(200);
			expect(mockGetAuthHeaders).not.toHaveBeenCalled();
			expect(fn.mock.calls[0][0]).toMatchObject({
				baseUrl: INSTANCE,
				authHeaders: { "X-UserToken": "tok1" }
			});
			expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
			expect(String(mockFetch.mock.calls[0][0])).toContain(
				`instanceUrl=${encodeURIComponent(INSTANCE)}`
			);
		} finally {
			mockConfig.baseUrl = "https://test.service-now.com";
			mockConfig.username = "test-user";
			mockConfig.password = "test-password";
		}
	});

	it("returns 401 unchanged when no instanceUrl is provided (AuthService path)", async () => {
		const fn = vi.fn().mockResolvedValue(makeResponse(401));
		const r = await withAuthRetry(undefined, fn);
		expect(r.statusCode).toBe(401);
		expect(fn).toHaveBeenCalledOnce();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("on 401: if local server has FRESHER creds (e.g. MCP button just synced), retries with them and skips browser auth", async () => {
		// 1st fetch: initial resolve → tok1 (the stale one we'll get 401 on)
		// 2nd fetch: re-resolve after 401 → tok2 (button-synced, different)
		mockFetch
			.mockResolvedValueOnce(credentialResponse("tok1"))
			.mockResolvedValueOnce(credentialResponse("tok2"));

		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const r = await withAuthRetry(INSTANCE, fn);

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		// Second call got the fresher creds
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		// Should NOT have called DELETE — local server already had what we needed
		const deleteCalls = mockFetch.mock.calls.filter(
			(c) => c[1] && c[1].method === "DELETE"
		);
		expect(deleteCalls).toHaveLength(0);
	});

	it("on 401: records the rejection for the same generation and triggers browser auth", async () => {
		// 1st fetch: initial resolve → tok1
		// 2nd fetch: re-resolve after 401 → tok1 again (no fresh sync happened)
		// 3rd fetch: report the 401 → the store tombstones gen-tok1
		// 4th fetch: recovery read → tombstone, so browser auth is recoverable
		// 5th fetch: poll → tok2 (user just authenticated via browser)
		// 6th fetch: report the retry's 2xx for gen-tok2
		mockFetch
			.mockResolvedValueOnce(credentialResponse("tok1")) // initial
			.mockResolvedValueOnce(credentialResponse("tok1")) // re-resolve (same)
			.mockResolvedValueOnce(verificationResponse("gen-tok1", 401)) // rejection
			.mockResolvedValueOnce(tombstoneResponse("gen-tok1")) // recovery read
			.mockResolvedValue(credentialResponse("tok2")); // browser-auth poll(s)

		vi.useFakeTimers();
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		// advance timers to let pollForCredentials tick
		await vi.advanceTimersByTimeAsync(3000);
		const r = await promise;

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		const verificationBodies = mockFetch.mock.calls
			.filter((call) => String(call[0]).includes("/mcp/credentials/instance/verification"))
			.map((call) => JSON.parse(String((call[1] as { body: string }).body)));
		expect(verificationBodies).toEqual([
			{ instanceUrl: INSTANCE, generationId: "gen-tok1", statusCode: 401 },
			{ instanceUrl: INSTANCE, generationId: "gen-tok2", statusCode: 200 }
		]);
		vi.useRealTimers();
	});

	it("drains the body of the first response before retrying", async () => {
		mockFetch
			.mockResolvedValueOnce(credentialResponse("tok1"))
			.mockResolvedValueOnce(credentialResponse("tok2"));

		const firstResponse = makeResponse(401);
		const responses = [firstResponse, makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		await withAuthRetry(INSTANCE, fn);

		expect(firstResponse.body.dump).toHaveBeenCalledOnce();
	});

	it("on 401: if step-1 re-resolve throws, records the rejection and falls through to browser auth", async () => {
		// Sequence:
		// 1. initial resolve → tok1
		// 2. step-1 re-resolve throws (e.g., local server transient error)
		// 3. report the 401 → the store tombstones gen-tok1
		// 4. recovery read → tombstone
		// 5. poll → tok2
		mockFetch
			.mockResolvedValueOnce(credentialResponse("tok1")) // initial
			.mockRejectedValueOnce(new Error("ECONNRESET")) // step-1 re-resolve throws
			.mockResolvedValueOnce(verificationResponse("gen-tok1", 401)) // rejection
			.mockResolvedValueOnce(tombstoneResponse("gen-tok1")) // recovery read
			.mockResolvedValue(credentialResponse("tok2")); // browser-auth poll

		vi.useFakeTimers();
		const responses = [makeResponse(401), makeResponse(200)];
		const fn = vi.fn().mockImplementation(() => Promise.resolve(responses.shift()));

		const promise = withAuthRetry(INSTANCE, fn);
		await vi.advanceTimersByTimeAsync(3000);
		const r = await promise;

		expect(r.statusCode).toBe(200);
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn.mock.calls[1][0].authHeaders["X-UserToken"]).toBe("tok2");
		// The rejection was still attributed to the generation that 401'd, even
		// though step 1 could not confirm it was still current.
		const verificationCall = mockFetch.mock.calls.find((call) =>
			String(call[0]).includes("/mcp/credentials/instance/verification")
		);
		expect(JSON.parse(String((verificationCall?.[1] as { body: string }).body))).toEqual({
			instanceUrl: INSTANCE,
			generationId: "gen-tok1",
			statusCode: 401
		});
		vi.useRealTimers();
	});
});
