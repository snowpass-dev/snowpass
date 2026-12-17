/**
 * Unit tests for contextResolver.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://startup.service-now.com",
		auth: {
			browserServerPort: "9999"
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

import { resolveContext } from "./contextResolver.js";
import { resolveInstanceContext } from "./instanceCredentials.js";
import { AuthService } from "./AuthService.js";

describe("resolveContext", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("delegates to resolveInstanceContext when instanceUrl is provided", async () => {
		const fakeCtx = {
			baseUrl: "https://acme.service-now.com",
			authHeaders: { "X-UserToken": "tok1" }
		};
		vi.mocked(resolveInstanceContext).mockResolvedValueOnce(fakeCtx);

		const ctx = await resolveContext("https://acme.service-now.com");
		expect(resolveInstanceContext).toHaveBeenCalledWith(
			"https://acme.service-now.com"
		);
		expect(ctx).toBe(fakeCtx);
	});

	it("uses SNOWPASS_CONFIG.baseUrl + AuthService when instanceUrl is omitted", async () => {
		const fakeHeaders = { Authorization: "Basic abc123" };
		const mockAuthInstance = { getAuthHeaders: vi.fn().mockResolvedValueOnce(fakeHeaders) };
		vi.mocked(AuthService.getInstance).mockReturnValueOnce(mockAuthInstance as any);

		const ctx = await resolveContext();
		expect(ctx.baseUrl).toBe("https://startup.service-now.com");
		expect(ctx.authHeaders).toBe(fakeHeaders);
		expect(resolveInstanceContext).not.toHaveBeenCalled();
	});

	it("uses SNOWPASS_CONFIG.baseUrl + AuthService when instanceUrl is undefined", async () => {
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
			resolveContext("https://acme.service-now.com")
		).rejects.toThrow("No credentials found");
	});

	it("propagates errors from AuthService.getAuthHeaders", async () => {
		const mockAuthInstance = {
			getAuthHeaders: vi.fn().mockRejectedValueOnce(new Error("Auth failure"))
		};
		vi.mocked(AuthService.getInstance).mockReturnValueOnce(mockAuthInstance as any);
		await expect(resolveContext()).rejects.toThrow("Auth failure");
	});
});
