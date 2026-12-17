/**
 * Unit tests for contextResolver.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://startup.service-now.com",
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
		getInstance: vi.fn(() => ({
			getAuthHeaders: vi.fn()
		}))
	}
}));

vi.mock("./instanceCredentials.js", () => ({
	resolveInstanceContext: vi.fn()
}));

import { NoDefaultInstanceError, resolveContext } from "./contextResolver.js";
import { SNC_CONFIG } from "../config/index.js";
import { resolveInstanceContext } from "./instanceCredentials.js";
import { AuthService } from "./AuthService.js";

describe("resolveContext", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("delegates to resolveInstanceContext when instanceUrl is provided", async () => {
		const fakeCtx = {
			baseUrl: "https://dev12345.service-now.com",
			authHeaders: { "X-UserToken": "tok1" }
		};
		vi.mocked(resolveInstanceContext).mockResolvedValueOnce(fakeCtx);

		const ctx = await resolveContext("https://dev12345.service-now.com");
		expect(resolveInstanceContext).toHaveBeenCalledWith(
			"https://dev12345.service-now.com"
		);
		expect(ctx).toBe(fakeCtx);
	});

	it("uses SNC_CONFIG.baseUrl + AuthService when instanceUrl is omitted", async () => {
		const fakeHeaders = { Authorization: "Basic abc123" };
		const mockAuthInstance = { getAuthHeaders: vi.fn().mockResolvedValueOnce(fakeHeaders) };
		vi.mocked(AuthService.getInstance).mockReturnValueOnce(mockAuthInstance as any);

		const ctx = await resolveContext();
		expect(ctx.baseUrl).toBe("https://startup.service-now.com");
		expect(ctx.authHeaders).toBe(fakeHeaders);
		expect(resolveInstanceContext).not.toHaveBeenCalled();
	});

	it("uses SNC_CONFIG.baseUrl + AuthService when instanceUrl is undefined", async () => {
		const fakeHeaders = { Authorization: "Basic abc123" };
		const mockAuthInstance = { getAuthHeaders: vi.fn().mockResolvedValueOnce(fakeHeaders) };
		vi.mocked(AuthService.getInstance).mockReturnValueOnce(mockAuthInstance as any);

		const ctx = await resolveContext(undefined);
		expect(ctx.baseUrl).toBe("https://startup.service-now.com");
	});

	it("propagates errors from resolveInstanceContext", async () => {
		vi.mocked(resolveInstanceContext).mockRejectedValueOnce(
			new Error("No credentials found")
		);
		await expect(
			resolveContext("https://dev12345.service-now.com")
		).rejects.toThrow("No credentials found");
	});

	it("propagates errors from AuthService.getAuthHeaders", async () => {
		const mockAuthInstance = {
			getAuthHeaders: vi.fn().mockRejectedValueOnce(new Error("Auth failure"))
		};
		vi.mocked(AuthService.getInstance).mockReturnValueOnce(mockAuthInstance as any);
		await expect(resolveContext()).rejects.toThrow("Auth failure");
	});

	it("serves a default instance without credentials through the companion, never AuthService", async () => {
		const config = SNC_CONFIG as { username?: string; password?: string };
		const saved = { username: config.username, password: config.password };
		config.username = undefined;
		config.password = undefined;
		const fakeCtx = { baseUrl: "https://startup.service-now.com", authHeaders: { "X-UserToken": "t" } };
		vi.mocked(resolveInstanceContext).mockResolvedValueOnce(fakeCtx);
		try {
			expect(await resolveContext(undefined)).toBe(fakeCtx);
			expect(resolveInstanceContext).toHaveBeenCalledWith("https://startup.service-now.com");
			expect(AuthService.getInstance).not.toHaveBeenCalled();
		} finally {
			Object.assign(config, saved);
		}
	});

	it("fails with a clear error when instanceUrl is omitted and no default instance is configured", async () => {
		const saved = SNC_CONFIG.baseUrl;
		(SNC_CONFIG as { baseUrl?: string }).baseUrl = undefined;
		try {
			const error = await resolveContext(undefined).catch((e) => e);
			expect(error).toBeInstanceOf(NoDefaultInstanceError);
			expect(error.message).toContain("Pass instanceUrl");
			expect(error.message).toContain("SNC_BASE_URL");
			expect(AuthService.getInstance).not.toHaveBeenCalled();
		} finally {
			(SNC_CONFIG as { baseUrl?: string }).baseUrl = saved;
		}
	});
});
