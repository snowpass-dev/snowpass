/**
 * Token rotation and cookie refresh in withAuthRetry.
 *
 * Live behaviour these mirror: with a valid session and a stale or missing
 * X-UserToken, the instance answers 401 with `X-Is-Logged-In: true` and the
 * session's current token in `X-UserToken-Response`; retrying with it works.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const cfg = vi.hoisted(() => ({ baseUrl: "", auth: { type: "browser" as string } }));
vi.mock("@config/index.js", () => ({ SNOWPASS_CONFIG: cfg }));
vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock("@auth/AuthService.js", () => ({
	AuthService: { getInstance: () => ({ getAuthHeaders: vi.fn() }) }
}));
vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

import { captureInstanceSession } from "@auth/browserLogin.js";
import { withAuthRetry } from "@auth/withAuthRetry.js";
import {
	clearInstanceCredentialsCache,
	resolveInstanceContext,
	mergeCookieHeader
} from "@auth/instanceCredentials.js";
import { resetMetadataCache } from "@auth/localCredentialStore.js";

const mockCapture = vi.mocked(captureInstanceSession);
const INSTANCE = "https://t.service-now.com";

function res(statusCode: number, headers: Record<string, string | string[]> = {}) {
	return { statusCode, headers, body: { dump: vi.fn().mockResolvedValue(undefined) } } as never;
}

beforeEach(() => {
	process.env.SNOWPASS_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "snowpass-rot-"));
	resetMetadataCache();
	clearInstanceCredentialsCache();
	mockCapture.mockReset();
	mockCapture.mockResolvedValue({
		instanceUrl: INSTANCE,
		token: "old-token",
		cookie: "JSESSIONID=s1; glide_session_store=g1; BIGipServerpool_t=n1",
		generationId: "gen-1",
		capturedAt: new Date().toISOString()
	});
});

describe("token rotation", () => {
	it("retries once with the returned token, without opening a browser", async () => {
		const seen: string[] = [];
		const fn = vi.fn(async (ctx: any) => {
			seen.push(ctx.authHeaders["X-UserToken"]);
			return seen.length === 1
				? res(401, { "x-is-logged-in": "true", "x-usertoken-response": "new-token" })
				: res(200);
		});

		const response: any = await withAuthRetry(INSTANCE, fn);

		expect(response.statusCode).toBe(200);
		expect(seen).toEqual(["old-token", "new-token"]);
		// One silent capture to resolve the first context; no interactive login.
		expect(mockCapture).toHaveBeenCalledTimes(1);
		const held = await resolveInstanceContext(INSTANCE);
		expect(held.authHeaders["X-UserToken"]).toBe("new-token");
		expect(held.generationId).not.toBe("gen-1");
	});

	it("ignores the header when the session is not logged in", async () => {
		const fn = vi
			.fn()
			.mockResolvedValueOnce(res(401, { "x-is-logged-in": "false", "x-usertoken-response": "x" }))
			.mockResolvedValue(res(200));
		mockCapture.mockResolvedValueOnce({
			instanceUrl: INSTANCE,
			token: "old-token",
			cookie: "JSESSIONID=s1",
			generationId: "gen-1",
			capturedAt: new Date().toISOString()
		});
		// Normal recovery ran instead of the rotation path: its re-capture returns
		// the same generation, which that path reports as an error.
		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("did not produce new credentials");
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it("does not retry when the returned token is the one already sent", async () => {
		const fn = vi
			.fn()
			.mockResolvedValueOnce(res(401, { "x-is-logged-in": "true", "x-usertoken-response": "old-token" }))
			.mockResolvedValue(res(200));
		await expect(withAuthRetry(INSTANCE, fn)).rejects.toThrow("did not produce new credentials");
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it("falls through to the normal recovery when the rotated token is refused too", async () => {
		const tokens: string[] = [];
		const fn = vi.fn(async (ctx: any) => {
			tokens.push(ctx.authHeaders["X-UserToken"]);
			if (tokens.length === 1)
				return res(401, { "x-is-logged-in": "true", "x-usertoken-response": "new-token" });
			if (tokens.length === 2) return res(401);
			return res(200);
		});
		mockCapture
			.mockResolvedValueOnce({
				instanceUrl: INSTANCE,
				token: "old-token",
				cookie: "JSESSIONID=s1",
				generationId: "gen-1",
				capturedAt: new Date().toISOString()
			})
			.mockResolvedValue({
				instanceUrl: INSTANCE,
				token: "fresh-token",
				cookie: "JSESSIONID=s2",
				generationId: "gen-2",
				capturedAt: new Date().toISOString()
			});
		const response: any = await withAuthRetry(INSTANCE, fn);
		expect(response.statusCode).toBe(200);
		expect(tokens).toEqual(["old-token", "new-token", "fresh-token"]);
	});
});

describe("cookie refresh", () => {
	it("updates re-issued values of cookies already held", async () => {
		const fn = vi
			.fn()
			.mockResolvedValueOnce(
				res(200, {
					"set-cookie": [
						"glide_session_store=g2; Path=/; HttpOnly",
						"BIGipServerpool_t=n2; Path=/",
						"new_cookie=zzz; Path=/"
					]
				})
			)
			.mockResolvedValue(res(200));
		await withAuthRetry(INSTANCE, fn);
		await withAuthRetry(INSTANCE, fn);
		const cookie = (fn.mock.calls[1][0] as any).authHeaders.Cookie;
		expect(cookie).toBe("JSESSIONID=s1; glide_session_store=g2; BIGipServerpool_t=n2");
	});
});

describe("mergeCookieHeader", () => {
	it("ignores expired and empty values", () => {
		expect(
			mergeCookieHeader("a=1; b=2", ["a=; Path=/", "b=3; Max-Age=0", "a=9; Expires=Thu, 01 Jan 1970 00:00:00 GMT"])
		).toBe("a=1; b=2");
	});
});
