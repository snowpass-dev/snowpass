/**
 * Startup-configured authentication (basic, token, OAuth) is deliberately outside
 * the schema-v3 credential lifecycle, and this suite is the evidence for that.
 *
 * The v2 lifecycle is about *origin-keyed companion credentials*: a generation per
 * instance origin, verification evidence recorded from named-instance actions, and
 * a bounded browser recovery. None of that applies to a provider configured at
 * startup, which has one fixed set of credentials for the whole process and
 * handles its own refresh. The spec made that boundary explicit (implementation
 * decision 26), so it is asserted here rather than left to assumption.
 *
 * Provider internals are covered by each provider's own suite; what matters here
 * is only that the retry wrapper leaves them alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./AuthService.js", () => ({
	AuthService: {
		getInstance: vi.fn()
	}
}));

// The startup-configured default instance these requests go to.
vi.mock("../config/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../config/index.js")>();
	// Credentials make it a credential-configured default; without them it would be
	// served by its browser session through the companion (see contextResolver).
	return {
		...actual,
		SNC_CONFIG: {
			...actual.SNC_CONFIG,
			baseUrl: "https://startup.service-now.com",
			username: "startup-user",
			password: "startup-password"
		}
	};
});

vi.mock("./openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

import { openInBrowser } from "./openBrowser.js";
import { AuthService } from "./AuthService.js";
import { AuthFactory, AuthType } from "./AuthFactory.js";
import { withAuthRetry } from "./withAuthRetry.js";
import type { IAuthProvider } from "./interfaces/IAuthProvider.js";

const BASE_URL = "https://startup.service-now.com";
const TYPES = [AuthType.BASIC, AuthType.TOKEN, AuthType.OAUTH];
const mockExec = vi.mocked(openInBrowser);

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
	vi.mocked(AuthService.getInstance).mockReturnValue(stubProvider(type) as never);
}

describe("startup-configured authentication is outside the v2 credential lifecycle", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		// Any credential-store traffic is the bug this suite exists to catch: a
		// startup-configured provider has no origin-keyed entry to read, write,
		// or verify.
		fetchMock.mockReset();
		fetchMock.mockRejectedValue(new Error("credential store must not be contacted"));
		vi.stubGlobal("fetch", fetchMock);
		mockExec.mockReset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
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
				clientSecret: "startup-secret",
				accessToken: "startup-access-token"
			})
		];

		expect(providers.map((provider) => provider.getType())).toEqual(TYPES);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(TYPES)("routes a %s request without any credential-store traffic", async (type) => {
		useProvider(type);

		const request = vi.fn(async () => ({ statusCode: 200 }) as never);
		const response = await withAuthRetry(undefined, request);

		expect(response.statusCode).toBe(200);
		expect(request).toHaveBeenCalledOnce();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(mockExec).not.toHaveBeenCalled();
	});

	it.each(TYPES)("does not retry a %s request that answers 401", async (type) => {
		useProvider(type);

		const request = vi
			.fn()
			.mockResolvedValue({ statusCode: 401, body: { dump: async () => undefined } } as never);

		// The provider owns its own refresh; the origin-keyed recovery must not
		// engage, because there is no generation to record a rejection against.
		const response = await withAuthRetry(undefined, request);

		expect(response.statusCode).toBe(401);
		expect(request).toHaveBeenCalledOnce();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("records no verification evidence for a startup-configured request", async () => {
		useProvider(AuthType.TOKEN);

		await withAuthRetry(undefined, vi.fn(async () => ({ statusCode: 200 }) as never));

		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("still refuses to build a browser provider from configuration", () => {
		// The origin-keyed companion path is not a configurable auth type, so it
		// cannot be confused with a startup-configured one.
		expect(() =>
			AuthFactory.createAuthProvider({ type: "browser" as AuthType, baseUrl: BASE_URL })
		).toThrow();
	});
});
