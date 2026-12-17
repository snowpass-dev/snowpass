/**
 * Unit tests for instanceCredentials.ts
 */
import { CAPTURE_PATH } from "@auth/capturePath.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";

vi.mock("@config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://test.service-now.com",
		auth: {
			companionPort: "9999"
		}
	}
}));

vi.mock("@utils/index.js", () => ({
	logger: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		debug: vi.fn()
	}
}));

// Prevent actual browser windows from opening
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

import {
	resolveInstanceContext,
	peekInstanceCredentials,
	peekStoredInstanceStatus,
	clearInstanceCredentialsCache,
	clearCachedInstanceCredentials,
	reauthenticateRejectedInstance,
	AUTH_POLL_INTERVAL_MS,
	AUTH_TIMEOUT_MS,
	CACHE_TTL_MS
} from "@auth/instanceCredentials.js";
import { openInBrowser } from "./openBrowser.js";

const mockExec = vi.mocked(openInBrowser);

const OTHER_ORIGIN = "https://other-instance.service-now.com";
const THIRD_ORIGIN = "https://third-instance.service-now.com";

/** The schema-v3 bulk safe-metadata envelope, as the local server answers it. */
function response(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : "Error",
		json: async () => body
	};
}

function bulkResponse(instances: unknown[]) {
	return {
		ok: true,
		status: 200,
		json: async () => ({
			success: true,
			schemaVersion: 3,
			serverTime: "2026-09-25T12:00:00.000Z",
			instances
		})
	};
}

// Helper: a successful credential response for a given token/cookie
function credentialResponse(
	instanceUrl: string,
	token: string | null = "tok1",
	cookie: string | null = null
) {
	const tombstone = token === null && cookie === null;
	return {
		ok: true,
		status: 200,
		json: async () => ({
			success: true,
			schemaVersion: 3,
			instanceUrl,
			generationId: `gen-${token ?? "none"}-${cookie ?? "none"}`,
			token,
			cookie,
			lastVerification: tombstone
				? {
						result: "rejected",
						observedAt: "2026-09-25T12:00:00.000Z",
						statusCode: 401
					}
				: null
		})
	};
}

/**
 * The frozen schema-v3 "no entry for this origin" answer. A 404 without this
 * structured envelope means the origin-keyed route is missing entirely (an
 * extension older than the contract), which is an upgrade error, not a missing
 * credential — see the cross-version contract suite.
 */
const notFoundResponse = response({
	success: false,
	error: { code: "not_found", message: "No credentials for instanceUrl" }
}, 404);

/** An extension that predates the origin-keyed routes: 404 with no envelope. */
const missingRouteResponse = { ok: false, status: 404, statusText: "Not Found" };

describe("instanceCredentials", () => {
	beforeEach(() => {
		clearInstanceCredentialsCache();
		mockFetch.mockReset();
		mockExec.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	// ── normalizeInstanceUrl ──────────────────────────────────────────────────

	describe("normalizeInstanceUrl", () => {
		it("normalizes a URL with path to its origin", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com")
			);
			const ctx = await resolveInstanceContext(
				"https://dev12345.service-now.com/nav_to.do?uri=..."
			);
			expect(ctx.baseUrl).toBe("https://dev12345.service-now.com");
		});

		it("throws immediately for a non-URL string (no network call)", async () => {
			await expect(resolveInstanceContext("dev12345")).rejects.toThrow(
				'Invalid instanceUrl: "dev12345"'
			);
			expect(mockFetch).not.toHaveBeenCalled();
		});
	});

	// ── HTTP error handling ───────────────────────────────────────────────────

	describe("non-404 server errors", () => {
		it("throws on 500 without triggering browser auth", async () => {
			mockFetch.mockResolvedValueOnce({
				ok: false,
				status: 500,
				statusText: "Internal Server Error"
			});
			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow("500 Internal Server Error");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("throws when fetch itself rejects (server not running)", async () => {
			mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow("ECONNREFUSED");
			expect(mockExec).not.toHaveBeenCalled();
		});
	});

	// ── Contract compatibility ────────────────────────────────────────────────

	describe("extension older than the schema-v3 contract", () => {
		it("reports an upgrade error instead of opening a browser for a missing route", async () => {
			mockFetch.mockResolvedValueOnce(missingRouteResponse);

			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow(/Upgrade the companion and servicenow-mcp/);
			// The browser flow can never succeed against an extension without the
			// origin-keyed route, so it must not be opened.
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("keeps a genuine 'never authenticated' origin on the browser path", async () => {
			vi.useFakeTimers();
			mockFetch
				.mockResolvedValueOnce(notFoundResponse)
				.mockResolvedValue(credentialResponse("https://dev12345.service-now.com"));

			const promise = resolveInstanceContext("https://dev12345.service-now.com");
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);

			await expect(promise).resolves.toMatchObject({ baseUrl: "https://dev12345.service-now.com" });
			expect(mockExec).toHaveBeenCalledOnce();
		});
	});

	// ── Successful credential resolution ─────────────────────────────────────

	describe("credential resolution", () => {
		it("returns context with X-UserToken when token is present", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "mytoken", null)
			);
			const ctx = await resolveInstanceContext("https://dev12345.service-now.com");
			expect(ctx.baseUrl).toBe("https://dev12345.service-now.com");
			expect(ctx.authHeaders["X-UserToken"]).toBe("mytoken");
			expect(ctx.authHeaders["Cookie"]).toBeUndefined();
		});

		it("returns context with Cookie when cookie is present", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", null, "JSESSIONID=abc123")
			);
			const ctx = await resolveInstanceContext("https://dev12345.service-now.com");
			expect(ctx.authHeaders["Cookie"]).toBe("JSESSIONID=abc123");
			expect(ctx.authHeaders["X-UserToken"]).toBeUndefined();
		});

		it("returns both token and cookie when both are present", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "tok1", "JSESSIONID=abc")
			);
			const ctx = await resolveInstanceContext("https://dev12345.service-now.com");
			// The credential is identity only: content negotiation is the
			// request's job, so nothing else may appear in authHeaders.
			expect(ctx.authHeaders).toEqual({
				"X-UserToken": "tok1",
				Cookie: "JSESSIONID=abc"
			});
		});

		it("carries the normalized origin and generation internally with the request context", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "tok1")
			);

			const ctx = await resolveInstanceContext(
				"https://dev12345.service-now.com/nav_to.do?uri=x"
			);

			expect(ctx.credentialOrigin).toBe("https://dev12345.service-now.com");
			expect(ctx.generationId).toBe("gen-tok1-none");
			expect(Object.values(ctx.authHeaders)).not.toContain(ctx.generationId);
		});

		it("surfaces a rejected tombstone as a structured error instead of re-authenticating", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", null, null)
			);
			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow("are empty");
			// The last observed rejection stays visible; opening another browser
			// flow here would hide it. The 401 recovery path is what recovers a
			// tombstone, deliberately.
			expect(mockExec).not.toHaveBeenCalled();
			expect(mockFetch).toHaveBeenCalledTimes(1);
		});
	});

	// ── Positive cache ────────────────────────────────────────────────────────

	describe("positive cache", () => {
		it("does not fetch again within cache TTL", async () => {
			mockFetch.mockResolvedValue(
				credentialResponse("https://dev12345.service-now.com")
			);
			await resolveInstanceContext("https://dev12345.service-now.com");
			await resolveInstanceContext("https://dev12345.service-now.com");
			expect(mockFetch).toHaveBeenCalledTimes(1);
		});

		it("fetches again after positive cache TTL expires", async () => {
			vi.useFakeTimers();
			mockFetch.mockResolvedValue(
				credentialResponse("https://dev12345.service-now.com")
			);
			await resolveInstanceContext("https://dev12345.service-now.com");
			vi.advanceTimersByTime(CACHE_TTL_MS + 1);
			await resolveInstanceContext("https://dev12345.service-now.com");
			expect(mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	// ── Browser auth flow ─────────────────────────────────────────────────────

	describe("browser auth flow (triggered on 404)", () => {
		it("opens browser tab to the capture page when credentials are missing", async () => {
			vi.useFakeTimers();
			// Initial 404, then credential appears on first poll
			mockFetch
				.mockResolvedValueOnce(notFoundResponse)
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com")
				);

			const promise = resolveInstanceContext("https://dev12345.service-now.com");
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			const ctx = await promise;

			expect(mockExec).toHaveBeenCalledOnce();
			const openCmd = mockExec.mock.calls[0][0] as string;
			expect(openCmd).toContain(
				`https://dev12345.service-now.com/login.do?sysparm_url=${encodeURIComponent(CAPTURE_PATH)}`
			);
			expect(ctx.authHeaders["X-UserToken"]).toBe("tok1");
		});

		it("polls until credentials appear (succeeds on 3rd poll)", async () => {
			vi.useFakeTimers();
			mockFetch
				.mockResolvedValueOnce(notFoundResponse) // initial check
				.mockResolvedValueOnce(notFoundResponse) // poll 1
				.mockResolvedValueOnce(notFoundResponse) // poll 2
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com")
				); // poll 3+

			const promise = resolveInstanceContext("https://dev12345.service-now.com");
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS * 3 + 100);
			const ctx = await promise;

			expect(ctx.authHeaders["X-UserToken"]).toBe("tok1");
			expect(mockFetch).toHaveBeenCalledTimes(4); // 1 initial + 3 polls
		});

		it("times out and throws after AUTH_TIMEOUT_MS when credentials never appear", async () => {
			vi.useFakeTimers();
			mockFetch.mockResolvedValue(notFoundResponse);

			const promise = resolveInstanceContext("https://never.service-now.com");
			// Attach a no-op catch before advancing timers to avoid an "unhandled
			// rejection" warning — the real assertion is below.
			promise.catch(() => {});

			await vi.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + AUTH_POLL_INTERVAL_MS);

			await expect(promise).rejects.toThrow("Authentication timed out");
			expect(mockExec).toHaveBeenCalledOnce();
		});

		it("concurrent calls for the same URL open only one browser tab", async () => {
			vi.useFakeTimers();
			mockFetch
				.mockResolvedValueOnce(notFoundResponse) // first instance check
				.mockResolvedValueOnce(notFoundResponse) // second instance check
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com")
				); // polls

			const p1 = resolveInstanceContext("https://dev12345.service-now.com");
			const p2 = resolveInstanceContext("https://dev12345.service-now.com");

			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			await Promise.all([p1, p2]);

			// Only one browser tab opened despite two concurrent calls
			expect(mockExec).toHaveBeenCalledOnce();
		});

		it("caches credentials after successful browser auth", async () => {
			vi.useFakeTimers();
			mockFetch
				.mockResolvedValueOnce(notFoundResponse)
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com")
				);

			const promise = resolveInstanceContext("https://dev12345.service-now.com");
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			await promise;

			// Second call within TTL should use cache — no extra fetch
			const fetchCountAfterFirstCall = mockFetch.mock.calls.length;
			await resolveInstanceContext("https://dev12345.service-now.com");
			expect(mockFetch).toHaveBeenCalledTimes(fetchCountAfterFirstCall);
		});
	});

	// ── clearInstanceCredentialsCache ─────────────────────────────────────────

	describe("clearInstanceCredentialsCache", () => {
		it("forces a fresh fetch after clearing", async () => {
			mockFetch.mockResolvedValue(
				credentialResponse("https://dev12345.service-now.com")
			);
			await resolveInstanceContext("https://dev12345.service-now.com");
			clearInstanceCredentialsCache();
			await resolveInstanceContext("https://dev12345.service-now.com");
			expect(mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	// ── Rejected-generation recovery ─────────────────────────────────────────

	describe("reauthenticateRejectedInstance", () => {
		it("treats a rejection tombstone as recoverable and re-authenticates once", async () => {
			vi.useFakeTimers();
			// The store holds a tombstone for the rejected generation; the browser
			// flow writes a new generation, which the poll then picks up.
			mockFetch
				.mockResolvedValueOnce(
					credentialResponse("https://dev12345.service-now.com", null, null)
				)
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com", "fresh-token")
				);

			const promise = reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-none-none"
			);
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			const ctx = await promise;

			expect(ctx.authHeaders["X-UserToken"]).toBe("fresh-token");
			expect(ctx.generationId).toBe("gen-fresh-token-none");
			expect(ctx.capturedByBrowser).toBe(true);
			expect(mockExec).toHaveBeenCalledOnce();
			// Recovery only ever reads; the extension's origin write is the sole
			// way credentials enter the store.
			expect(
				mockFetch.mock.calls.filter((call) => {
					const method = (call[1] as { method?: string })?.method;
					return method !== undefined && method !== "GET";
				})
			).toHaveLength(0);
		});

		it("uses an already-stored newer generation without opening a browser", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "synced-token")
			);

			const ctx = await reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-superseded"
			);

			expect(ctx.authHeaders["X-UserToken"]).toBe("synced-token");
			expect(ctx.generationId).toBe("gen-synced-token-none");
			expect(ctx.capturedByBrowser).toBeUndefined();
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("ignores an entry still carrying the rejected generation", async () => {
			vi.useFakeTimers();
			// The rejection write was a no-op for a store that never applied it,
			// so the refused generation is still present and must not be reused.
			mockFetch
				.mockResolvedValueOnce(
					credentialResponse("https://dev12345.service-now.com", "refused-token")
				)
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com", "fresh-token")
				);

			const promise = reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-refused-token-none"
			);
			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			const ctx = await promise;

			expect(ctx.authHeaders["X-UserToken"]).toBe("fresh-token");
			expect(mockExec).toHaveBeenCalledOnce();
		});

		it("drops the cached entry for the rejected generation", async () => {
			// Populate the cache with the generation that is about to be refused.
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "refused-token")
			);
			await resolveInstanceContext("https://dev12345.service-now.com");
			const readsSoFar = mockFetch.mock.calls.length;

			// Recovery re-reads the store instead of trusting the cached entry.
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://dev12345.service-now.com", "synced-token")
			);
			const ctx = await reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-refused-token-none"
			);

			expect(mockFetch.mock.calls.length).toBe(readsSoFar + 1);
			expect(ctx.authHeaders["X-UserToken"]).toBe("synced-token");
		});

		it("concurrent recoveries for the same URL open only one browser tab", async () => {
			vi.useFakeTimers();
			mockFetch
				.mockResolvedValueOnce(
					credentialResponse("https://dev12345.service-now.com", null, null)
				)
				.mockResolvedValueOnce(
					credentialResponse("https://dev12345.service-now.com", null, null)
				)
				.mockResolvedValue(
					credentialResponse("https://dev12345.service-now.com", "fresh-token")
				);

			const p1 = reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-none-none"
			);
			const p2 = reauthenticateRejectedInstance(
				"https://dev12345.service-now.com",
				"gen-none-none"
			);

			await vi.advanceTimersByTimeAsync(AUTH_POLL_INTERVAL_MS + 100);
			const [first, second] = await Promise.all([p1, p2]);

			expect(mockExec).toHaveBeenCalledOnce();
			expect(first.authHeaders["X-UserToken"]).toBe("fresh-token");
			expect(second.authHeaders["X-UserToken"]).toBe("fresh-token");
		});

		it("propagates a store read failure instead of opening a browser", async () => {
			mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

			await expect(
				reauthenticateRejectedInstance(
					"https://dev12345.service-now.com",
					"gen-refused-token-none"
				)
			).rejects.toThrow("ECONNREFUSED");
			expect(mockExec).not.toHaveBeenCalled();
		});
	});

	// ── Credential isolation between instances ───────────────────────────────

	describe("credential isolation", () => {
		it("caches credentials per-instance — instance A's token is never returned for instance B", async () => {
			mockFetch
				.mockResolvedValueOnce(
					credentialResponse("https://a.service-now.com", "tokA")
				)
				.mockResolvedValueOnce(
					credentialResponse("https://b.service-now.com", "tokB")
				);

			const ctxA = await resolveInstanceContext("https://a.service-now.com");
			const ctxB = await resolveInstanceContext("https://b.service-now.com");

			expect(ctxA.baseUrl).toBe("https://a.service-now.com");
			expect(ctxA.authHeaders["X-UserToken"]).toBe("tokA");
			expect(ctxB.baseUrl).toBe("https://b.service-now.com");
			expect(ctxB.authHeaders["X-UserToken"]).toBe("tokB");
		});

		it("rejects a response that returns credentials keyed by a different origin", async () => {
			// Local server bug: we asked for instance A but it handed us back B's
			// credentials. Must throw rather than silently using them.
			mockFetch.mockResolvedValueOnce(
				credentialResponse("https://b.service-now.com", "tokB")
			);
			await expect(
				resolveInstanceContext("https://a.service-now.com")
			).rejects.toThrow(/Credential isolation violation/i);
		});

		it("recovering instance A does not affect instance B's cache", async () => {
			mockFetch
				.mockResolvedValueOnce(
					credentialResponse("https://a.service-now.com", "tokA")
				)
				.mockResolvedValueOnce(
					credentialResponse("https://b.service-now.com", "tokB")
				);

			await resolveInstanceContext("https://a.service-now.com");
			await resolveInstanceContext("https://b.service-now.com");

			clearCachedInstanceCredentials("https://a.service-now.com");

			// B should still be cached → resolveInstanceContext re-call uses cache
			const ctxB = await resolveInstanceContext("https://b.service-now.com");
			expect(ctxB.authHeaders["X-UserToken"]).toBe("tokB");
			// Three fetches total: A initial, B initial, and nothing for B again.
			expect(mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	// ── Defensive type validation ────────────────────────────────────────────

	describe("defensive response validation", () => {
		it("rejects a non-string token from the local server", async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					schemaVersion: 3,
					instanceUrl: "https://dev12345.service-now.com",
					generationId: "gen-1",
					token: 12345,
					cookie: "JSESSIONID=ok",
					lastVerification: null
				})
			});

			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow(
				// Sealed now: a non-string token fails the shape check of the unsealed pair.
				"sealed secrets could not be opened"
			);
		});

		it("rejects a non-string cookie from the local server", async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					schemaVersion: 3,
					instanceUrl: "https://dev12345.service-now.com",
					generationId: "gen-1",
					token: "tok1",
					cookie: { evil: "object" },
					lastVerification: null
				})
			});

			await expect(
				resolveInstanceContext("https://dev12345.service-now.com")
			).rejects.toThrow(
				// Sealed now: a non-string cookie fails the shape check of the unsealed pair.
				"sealed secrets could not be opened"
			);
		});
	});

	// ── Unified per-instance read only (no legacy fallback) ────────

	describe("unified credential path (legacy fixed-key path removed)", () => {
		it("reads a second instance from the per-instance path with a single store read", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse(OTHER_ORIGIN, "uni-token", "JSESSIONID=uni")
			);

			const ctx = await resolveInstanceContext(OTHER_ORIGIN);

			expect(ctx.baseUrl).toBe(OTHER_ORIGIN);
			expect(ctx.authHeaders["X-UserToken"]).toBe("uni-token");
			expect(ctx.authHeaders["Cookie"]).toBe("JSESSIONID=uni");
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(String(mockFetch.mock.calls[0][0])).toContain("/mcp/credentials/instance");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("reads a third instance from the per-instance path", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse(THIRD_ORIGIN, "uni-third-token", "JSESSIONID=uni")
			);

			const ctx = await resolveInstanceContext(THIRD_ORIGIN);

			expect(ctx.baseUrl).toBe(THIRD_ORIGIN);
			expect(ctx.authHeaders["X-UserToken"]).toBe("uni-third-token");
			expect(ctx.authHeaders["Cookie"]).toBe("JSESSIONID=uni");
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(String(mockFetch.mock.calls[0][0])).toContain("/mcp/credentials/instance");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("never calls the legacy GET /mcp/credentials endpoint when the per-instance entry is absent", async () => {
			mockFetch.mockResolvedValueOnce(notFoundResponse);

			const peek = await peekInstanceCredentials(OTHER_ORIGIN);

			expect(peek.entry).toBeNull();
			expect(peek.source).toBe("none");
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(String(mockFetch.mock.calls[0][0])).toBe(
				`http://127.0.0.1:9999/mcp/credentials/instance?instanceUrl=${encodeURIComponent(OTHER_ORIGIN)}`
			);
		});

		it("caches a second instance's credentials per-instance — a second resolve is served from cache", async () => {
			mockFetch.mockResolvedValueOnce(
				credentialResponse(OTHER_ORIGIN, "uni-token", "JSESSIONID=uni")
			);

			await resolveInstanceContext(OTHER_ORIGIN);
			await resolveInstanceContext(OTHER_ORIGIN);

			expect(mockFetch).toHaveBeenCalledTimes(1);
		});

		it("never calls the legacy path for instances that never had legacy keys", async () => {
			mockFetch.mockResolvedValueOnce(notFoundResponse);

			const peek = await peekInstanceCredentials("https://dev12345.service-now.com");

			expect(peek.entry).toBeNull();
			expect(peek.source).toBe("none");
			expect(mockFetch).toHaveBeenCalledTimes(1); // per-instance only
		});
	});

	// ── Peek-only lookup ─────────────────────────────────────────────────────

	describe("peek-only lookup (never triggers browser auth)", () => {
		it("peekInstanceCredentials reads the per-instance path without opening a browser or polling", async () => {
			mockFetch.mockResolvedValue(notFoundResponse);

			const peek = await peekInstanceCredentials(OTHER_ORIGIN);

			expect(peek.instanceUrl).toBe(OTHER_ORIGIN);
			expect(peek.entry).toBeNull();
			expect(peek.source).toBe("none");
			expect(mockExec).not.toHaveBeenCalled();
			// Exactly one per-instance read — no polling loop, no legacy read
			expect(mockFetch).toHaveBeenCalledTimes(1);
		});

		it("peekStoredInstanceStatus reads schema-v3 presence and evidence with one bulk request", async () => {
			mockFetch.mockResolvedValueOnce(
				bulkResponse([
					{
						instanceUrl: THIRD_ORIGIN,
						credentialPresent: true,
						lastVerification: {
							result: "accepted",
							observedAt: "2026-09-25T11:00:00.000Z",
							statusCode: 200
						}
					},
					{ instanceUrl: OTHER_ORIGIN, credentialPresent: true, lastVerification: null }
				])
			);

			const status = await peekStoredInstanceStatus(THIRD_ORIGIN);

			expect(status).toEqual({
				instanceUrl: THIRD_ORIGIN,
				credentialPresent: true,
				lastVerification: {
					result: "accepted",
					observedAt: "2026-09-25T11:00:00.000Z",
					statusCode: 200
				},
				lastCapturedAt: null,
				userName: null
			});
			// One bulk read, never a per-instance secret read, never a browser tab.
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(String(mockFetch.mock.calls[0][0])).toContain("/mcp/credentials/instances");
			expect(String(mockFetch.mock.calls[0][0])).not.toContain("instanceUrl=");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus keeps an unverified generation distinct from a verified one", async () => {
			mockFetch.mockResolvedValueOnce(
				bulkResponse([
					{ instanceUrl: OTHER_ORIGIN, credentialPresent: true, lastVerification: null }
				])
			);

			await expect(peekStoredInstanceStatus(OTHER_ORIGIN)).resolves.toEqual({
				instanceUrl: OTHER_ORIGIN,
				credentialPresent: true,
				lastVerification: null,
				lastCapturedAt: null,
				userName: null
			});
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus returns null for an origin the store does not hold", async () => {
			mockFetch.mockResolvedValueOnce(
				bulkResponse([
					{ instanceUrl: OTHER_ORIGIN, credentialPresent: true, lastVerification: null }
				])
			);

			await expect(peekStoredInstanceStatus(THIRD_ORIGIN)).resolves.toBeNull();
			expect(mockFetch).toHaveBeenCalledTimes(1);
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus reports a rejection tombstone rather than a missing origin", async () => {
			mockFetch.mockResolvedValueOnce(
				bulkResponse([
					{
						instanceUrl: THIRD_ORIGIN,
						credentialPresent: false,
						lastVerification: {
							result: "rejected",
							observedAt: "2026-09-25T09:00:00.000Z",
							statusCode: 401
						}
					}
				])
			);

			await expect(peekStoredInstanceStatus(THIRD_ORIGIN)).resolves.toEqual({
				instanceUrl: THIRD_ORIGIN,
				credentialPresent: false,
				lastVerification: {
					result: "rejected",
					observedAt: "2026-09-25T09:00:00.000Z",
					statusCode: 401
				},
				lastCapturedAt: null,
				userName: null
			});
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus never exposes a secret or a generation ID", async () => {
			mockFetch.mockResolvedValueOnce(
				bulkResponse([
					{ instanceUrl: OTHER_ORIGIN, credentialPresent: true, lastVerification: null }
				])
			);

			const status = await peekStoredInstanceStatus(OTHER_ORIGIN);

			expect(Object.keys(status!)).toEqual([
				"instanceUrl",
				"credentialPresent",
				"lastVerification",
				"lastCapturedAt",
				"userName"
			]);
		});

		it("peekStoredInstanceStatus surfaces an unreachable store instead of fabricating status", async () => {
			mockFetch.mockRejectedValue(new Error("ECONNREFUSED"));

			await expect(peekStoredInstanceStatus(OTHER_ORIGIN)).rejects.toThrow("ECONNREFUSED");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus rejects an invalid URL without contacting the store", async () => {
			await expect(peekStoredInstanceStatus("not-a-url")).rejects.toThrow("Invalid instanceUrl");
			expect(mockFetch).not.toHaveBeenCalled();
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peekStoredInstanceStatus honors an explicit local-server port", async () => {
			mockFetch.mockResolvedValueOnce(bulkResponse([]));

			await peekStoredInstanceStatus(OTHER_ORIGIN, { port: 8123 });

			expect(String(mockFetch.mock.calls[0][0])).toContain("127.0.0.1:8123");
		});

		it("peekInstanceCredentials surfaces transport errors without opening a browser", async () => {
			mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

			await expect(peekInstanceCredentials(OTHER_ORIGIN)).rejects.toThrow("ECONNREFUSED");
			expect(mockExec).not.toHaveBeenCalled();
		});

		it("peek honors an explicit local-server port", async () => {
			mockFetch.mockResolvedValue(notFoundResponse);

			await peekInstanceCredentials(OTHER_ORIGIN, { port: 8123 });

			expect(String(mockFetch.mock.calls[0][0])).toContain("127.0.0.1:8123");
		});
	});

});
