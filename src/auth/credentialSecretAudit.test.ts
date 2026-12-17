/**
 * Final secret-containment audit for the schema-v3 credential lifecycle.
 *
 * Three surfaces can leak credential material, and each is checked here with a
 * store deliberately seeded with recognisable secrets:
 *
 *   1. **Bulk status responses.** `list_instances` is the only public view of the
 *      store, so it must carry presence and historical evidence and nothing else.
 *   2. **Structured errors.** Every failure the local credential server can
 *      produce is driven through both status resolution and action resolution,
 *      and the resulting message is checked for secrets and generation IDs.
 *   3. **Logs.** Every logger call made during the whole lifecycle is captured
 *      and searched.
 *
 * The audit uses an in-memory store so it runs everywhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";

import { logger } from "@utils/index.js";
import { openInBrowser } from "./openBrowser.js";
import { clearInstanceCredentialsCache } from "@auth/instanceCredentials.js";
import { withAuthRetry, CredentialRejectedError } from "@auth/withAuthRetry.js";
import { handleListInstances } from "@tools/instance/list_instances.js";
import { fixture } from "../../tests/helpers/credentialStoreFixture.js";

vi.mock("./AuthService.js", () => ({
	AuthService: {
		getInstance: () => ({ getAuthHeaders: vi.fn().mockResolvedValue({}) })
	}
}));

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

const ORIGIN = "https://audit.service-now.com";
const OTHER_ORIGIN = "https://audit-other.service-now.com";
const PORT = 9123;

const SECRET_TOKEN = "SECRET-TOKEN-a1b2c3";
const SECRET_COOKIE = "JSESSIONID=SECRET-COOKIE-d4e5f6";
const REPLACEMENT_TOKEN = "SECRET-TOKEN-9999";
const GENERATION = "generation-SECRET-7777";
const BROWSER_GENERATION = "generation-from-browser";
const BROWSER_TOKEN = "token-from-browser-login";
const OBSERVED_AT = "2026-09-26T12:00:00.000Z";

/** Anything matching these must never leave the process. */
const FORBIDDEN = [
	SECRET_TOKEN,
	SECRET_COOKIE,
	REPLACEMENT_TOKEN,
	GENERATION,
	/generationId/,
	/"token"/,
	/"cookie"/
];

interface FakeEntry {
	generationId: string;
	token: string | null;
	cookie: string | null;
	lastVerification: { result: string; observedAt: string; statusCode: number } | null;
}

const instances = new Map<string, FakeEntry>();
let override: (() => { status: number; body: unknown }) | null = null;

function bulkEnvelope() {
	return {
		success: true,
		schemaVersion: 3,
		serverTime: OBSERVED_AT,
		instances: [...instances.entries()]
			.map(([instanceUrl, entry]) => ({
				instanceUrl,
				credentialPresent: !!(entry.token || entry.cookie),
				lastVerification: entry.lastVerification
			}))
			.sort((a, b) => a.instanceUrl.localeCompare(b.instanceUrl))
	};
}

function secretEnvelope(origin: string, entry: FakeEntry) {
	return {
		success: true,
		schemaVersion: 3,
		instanceUrl: origin,
		generationId: entry.generationId,
		token: entry.token,
		cookie: entry.cookie,
		lastVerification: entry.lastVerification
	};
}

const mockFetch = vi.fn(async (input: unknown, init?: RequestInit) => {
	const url = new URL(String(input));

	if (override) {
		const forced = override();
		return new Response(JSON.stringify(forced.body), { status: forced.status });
	}

	if (url.pathname === "/mcp/credentials/instances") {
		return new Response(JSON.stringify(bulkEnvelope()), { status: 200 });
	}

	if (url.pathname === "/mcp/credentials/instance" && init?.method !== "POST") {
		const entry = instances.get(url.searchParams.get("instanceUrl") ?? "");
		if (!entry) {
			return new Response(
				JSON.stringify({
					success: false,
					error: { code: "not_found", message: "No credentials for instanceUrl" }
				}),
				{ status: 404 }
			);
		}
		return new Response(JSON.stringify(secretEnvelope(url.searchParams.get("instanceUrl")!, entry)), {
			status: 200
		});
	}

	if (url.pathname === "/mcp/credentials/instance/verification") {
		const body = JSON.parse(String(init?.body)) as {
			instanceUrl: string;
			generationId: string;
			statusCode: number;
		};
		const entry = instances.get(body.instanceUrl);
		if (!entry) {
			return new Response(
				JSON.stringify({
					success: false,
					error: { code: "not_found", message: "No credentials for instanceUrl" }
				}),
				{ status: 404 }
			);
		}
		if (entry.generationId !== body.generationId) {
			return new Response(
				JSON.stringify({
					success: false,
					error: { code: "stale_generation", message: "no longer current" }
				}),
				{ status: 409 }
			);
		}
		if (body.statusCode === 401) {
			entry.token = null;
			entry.cookie = null;
			entry.lastVerification = {
				result: "rejected",
				observedAt: OBSERVED_AT,
				statusCode: 401
			};
		} else {
			entry.lastVerification = {
				result: "accepted",
				observedAt: OBSERVED_AT,
				statusCode: body.statusCode
			};
		}
		return new Response(
			JSON.stringify({
				success: true,
				schemaVersion: 3,
				instanceUrl: body.instanceUrl,
				generationId: body.generationId,
				lastVerification: entry.lastVerification
			}),
			{ status: 200 }
		);
	}

	throw new Error(`Unexpected credential request: ${url.pathname}`);
});

function textOf(response: { content: { text: string }[] }): string {
	return response.content.map((entry) => entry.text).join("\n");
}

function serialized(error: unknown): string {
	return `${String(error)}\n${JSON.stringify(error, Object.getOwnPropertyNames(error ?? {}))}`;
}

describe("credential secret containment audit", () => {
	beforeEach(() => {
		clearInstanceCredentialsCache();
		instances.clear();
		override = null;
		mockFetch.mockClear();
		vi.stubGlobal("fetch", withCompanionProtocol(mockFetch));
		instances.set(ORIGIN, {
			generationId: GENERATION,
			token: SECRET_TOKEN,
			cookie: SECRET_COOKIE,
			lastVerification: null
		});

		// A browser login that lands a new credential generation, standing in for
		// the browser extension's origin-keyed write.
		vi.mocked(openInBrowser).mockReset();
		vi.mocked(openInBrowser).mockImplementation((() => {
			instances.set(ORIGIN, {
				generationId: BROWSER_GENERATION,
				token: BROWSER_TOKEN,
				cookie: null,
				lastVerification: null
			});
		}) as never);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("emits no secret or generation ID from a bulk status response", async () => {
		instances.set(OTHER_ORIGIN, {
			generationId: "generation-other",
			token: REPLACEMENT_TOKEN,
			cookie: null,
			lastVerification: { result: "accepted", observedAt: OBSERVED_AT, statusCode: 200 }
		});

		const response = await handleListInstances({});
		const output = textOf(response);

		expect(response.isError).toBeUndefined();
		for (const pattern of FORBIDDEN) {
			expect(output, String(pattern)).not.toMatch(pattern);
		}
		// It is still useful output: both origins, with the evidence they earned.
		// Recovery-first ordering puts the unverified origin ahead of the verified one.
		expect(JSON.parse(output).instances).toEqual([
			{ instanceUrl: ORIGIN, credentialPresent: true, lastVerification: null, lastCapturedAt: null, userName: null },
			{
				instanceUrl: OTHER_ORIGIN,
				credentialPresent: true,
				lastVerification: { result: "accepted", observedAt: OBSERVED_AT, statusCode: 200 },
				lastCapturedAt: null,
				userName: null
			}
		]);
	});

	it("emits no secret or generation ID from a rejection tombstone", async () => {
		instances.set(ORIGIN, {
			generationId: GENERATION,
			token: null,
			cookie: null,
			lastVerification: { result: "rejected", observedAt: OBSERVED_AT, statusCode: 401 }
		});

		const output = textOf(await handleListInstances({}));

		for (const pattern of FORBIDDEN) {
			expect(output, String(pattern)).not.toMatch(pattern);
		}
		expect(JSON.parse(output).instances[0]).toEqual({
			instanceUrl: ORIGIN,
			credentialPresent: false,
			lastVerification: { result: "rejected", observedAt: OBSERVED_AT, statusCode: 401 },
			lastCapturedAt: null,
			userName: null
		});
	});

	it.each(
		Object.keys(fixture.operations.structuredError.errorCodes).filter(
			(code) => code !== "stale_generation" && code !== "not_found"
		)
	)("emits no secret or generation ID from the %s status error", async (code) => {
		override = () => ({
			status: fixture.operations.structuredError.errorCodes[code],
			body: { success: false, error: { code, message: `frozen ${code}` } }
		});

		const response = await handleListInstances({});

		expect(response.isError).toBe(true);
		for (const pattern of FORBIDDEN) {
			expect(textOf(response), `${code} / ${String(pattern)}`).not.toMatch(pattern);
		}
	});

	it.each(
		Object.keys(fixture.operations.structuredError.errorCodes).filter(
			(code) => code !== "stale_generation" && code !== "not_found"
		)
	)("emits no secret or generation ID from the %s action error", async (code) => {
		override = () => ({
			status: fixture.operations.structuredError.errorCodes[code],
			body: { success: false, error: { code, message: `frozen ${code}` } }
		});

		const request = vi.fn();
		const error = await withAuthRetry(ORIGIN, request as never).catch((thrown) => thrown);

		// The action never ran, and the failure named the problem without
		// quoting the credential it was about to use.
		expect(request).not.toHaveBeenCalled();
		for (const pattern of FORBIDDEN) {
			expect(serialized(error), `${code} / ${String(pattern)}`).not.toMatch(pattern);
		}
	});

	it(
		"emits no secret or generation ID from the terminal credential_rejected error",
		async () => {
			// Two 401s in a row: the action gives up after its one permitted retry,
			// so the second refusal is reported rather than retried again.
			const request = vi
				.fn()
				.mockResolvedValueOnce({ statusCode: 401, body: { dump: async () => undefined } })
				.mockResolvedValueOnce({ statusCode: 401, body: { dump: async () => undefined } });

			const error = await withAuthRetry(ORIGIN, request as never).catch((thrown) => thrown);

			expect(error).toBeInstanceOf(CredentialRejectedError);
			for (const pattern of FORBIDDEN) {
				expect(serialized(error), String(pattern)).not.toMatch(pattern);
			}
			// The tombstone is real: the refused secrets are gone from the store.
			expect(instances.get(ORIGIN)).toMatchObject({ token: null, cookie: null });
		},
		30_000
	);

	it(
		"emits no secret or generation ID in any log line across the lifecycle",
		async () => {
			const answer = (statusCode: number) => ({
				statusCode,
				body: { dump: async () => undefined }
			});

			// A clean success, a 401 that recovers, and two failures that log.
			await withAuthRetry(ORIGIN, vi.fn(async () => answer(200)) as never);
			await withAuthRetry(
				ORIGIN,
				vi
					.fn()
					.mockResolvedValueOnce(answer(401))
					.mockResolvedValueOnce(answer(200)) as never
			);
			await handleListInstances({});
			await handleListInstances({ instanceUrl: ORIGIN });
			await handleListInstances({ instanceUrl: OTHER_ORIGIN });

			override = () => ({ status: 500, body: { success: false, error: { code: "store_corrupt", message: "corrupt" } } });
			await handleListInstances({});
			override = null;

			const logCalls = [
				...vi.mocked(logger).trace.mock.calls,
				...vi.mocked(logger).debug.mock.calls,
				...vi.mocked(logger).info.mock.calls,
				...vi.mocked(logger).warn.mock.calls,
				...vi.mocked(logger).error.mock.calls
			];
			expect(logCalls.length).toBeGreaterThan(0);

			const logs = JSON.stringify(logCalls);
			for (const pattern of FORBIDDEN) {
				expect(logs, String(pattern)).not.toMatch(pattern);
			}
			expect(logs).not.toMatch(/SECRET|sessionid|session-id/i);
			// The instance origin is fine to log; the credential behind it is not.
			expect(logs).toContain(ORIGIN);
		},
		30_000
	);
});
