/**
 * Startup-configured authentication (basic, token, OAuth) is deliberately
 * outside the origin-keyed credential lifecycle, and this suite is the
 * evidence for that.
 *
 * The origin-keyed lifecycle is about *browser-captured sessions*: a
 * generation per instance origin, verification evidence recorded from
 * named-instance actions, and a bounded browser recovery. None of that
 * applies to a provider configured at startup, which has one fixed set of
 * credentials for the whole process and handles its own refresh.
 *
 * Provider internals are covered by each provider's own suite; what matters
 * here is only that the retry wrapper leaves them alone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({
	baseUrl: "https://startup.service-now.com",
	auth: { type: "basic" as string }
}));

vi.mock("@config/index.js", () => ({ SNOWPASS_CONFIG: cfg }));

vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

vi.mock("@auth/AuthService.js", () => ({
	AuthService: {
		getInstance: vi.fn()
	}
}));

// The browser capture engine: any call here is the bug this suite exists to
// catch — a startup-configured provider has no origin-keyed entry to capture.
vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(async () => {
		throw new Error("the browser capture must not run for startup-configured auth");
	}),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

// The metadata store: recording evidence for startup-configured requests
// would invent a generation that does not exist.
vi.mock("@auth/localCredentialStore.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./localCredentialStore.js")>();
	return {
		...actual,
		recordVerification: vi.fn(() => {
			throw new Error("no evidence may be recorded for startup-configured auth");
		})
	};
});

import { captureInstanceSession } from "@auth/browserLogin.js";
import { recordVerification } from "@auth/localCredentialStore.js";
import { AuthService } from "@auth/AuthService.js";
import { AuthFactory, AuthType } from "@auth/AuthFactory.js";
import { withAuthRetry } from "@auth/withAuthRetry.js";
import type { IAuthProvider } from "@auth/interfaces/IAuthProvider.js";

const BASE_URL = "https://startup.service-now.com";
const TYPES = [AuthType.BASIC, AuthType.TOKEN, AuthType.OAUTH];

/**
 * A startup-configured provider as the retry wrapper sees it: one fixed set of
 * headers, and no knowledge of origins or generations.
 */
function stubProvider(type: AuthType): IAuthProvider {
	return {
		getAuthHeaders: vi.fn(async () => ({ Authorization: `stub-${type}` })),
		isValid: () => true,
		getType: () => type
	} as unknown as IAuthProvider;
}

function useProvider(type: AuthType): void {
	cfg.auth.type = type;
	vi.mocked(AuthService.getInstance).mockReturnValue(stubProvider(type) as never);
}

function makeResponse(statusCode: number) {
	return {
		statusCode,
		body: { dump: vi.fn().mockResolvedValue(undefined) },
		headers: {}
	} as never;
}

describe("startup-configured authentication is outside the v2 credential lifecycle", () => {
	beforeEach(() => {
		cfg.baseUrl = BASE_URL;
		vi.mocked(captureInstanceSession).mockClear();
		vi.mocked(recordVerification).mockClear();
	});

	it("still builds all three configured providers", () => {
		const providers = [
			AuthFactory.createAuthProvider({
				type: AuthType.BASIC,
				baseUrl: BASE_URL,
				username: "startup-user",
				password: "startup-pass"
			}),
			AuthFactory.createAuthProvider({
				type: AuthType.TOKEN,
				baseUrl: BASE_URL,
				username: "startup-user",
				password: "startup-token"
			}),
			AuthFactory.createAuthProvider({
				type: AuthType.OAUTH,
				baseUrl: BASE_URL,
				clientId: "startup-client",
				clientSecret: "startup-secret"
			})
		];
		expect(providers.map((p) => p.getType())).toEqual(TYPES);
	});

	for (const type of TYPES) {
		it(`routes a ${type} request without touching the capture store`, async () => {
			useProvider(type);
			const fn = vi.fn(async (ctx: { authHeaders: Record<string, string> }) => {
				expect(ctx.authHeaders).toEqual({ Authorization: `stub-${type}` });
				return makeResponse(200);
			});

			const response = await withAuthRetry(undefined, fn);

			expect(response.statusCode).toBe(200);
			expect(fn).toHaveBeenCalledOnce();
			expect(captureInstanceSession).not.toHaveBeenCalled();
			expect(recordVerification).not.toHaveBeenCalled();
		});

		it(`does not retry a ${type} request that answers 401`, async () => {
			useProvider(type);
			const fn = vi.fn().mockResolvedValue(makeResponse(401));

			const response = await withAuthRetry(undefined, fn);

			// The 401 is returned to the caller untouched: no re-resolve, no
			// rejection record, no browser recovery, no second request.
			expect(response.statusCode).toBe(401);
			expect(fn).toHaveBeenCalledOnce();
			expect(captureInstanceSession).not.toHaveBeenCalled();
			expect(recordVerification).not.toHaveBeenCalled();
		});
	}

	it("records no verification evidence for a startup-configured request", async () => {
		useProvider(AuthType.BASIC);
		const fn = vi.fn().mockResolvedValue(makeResponse(200));

		await withAuthRetry(undefined, fn);

		expect(recordVerification).not.toHaveBeenCalled();
	});
});
