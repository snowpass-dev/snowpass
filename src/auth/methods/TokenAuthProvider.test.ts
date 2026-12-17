/**
 * TokenAuthProvider unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock logger
vi.mock("../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	},
	getErrorMessage: vi.fn((err) => (err instanceof Error ? err.message : String(err)))
}));

// Import after mocks are set up
import { request } from "undici";
import { TokenAuthProvider } from "./TokenAuthProvider.js";

function createMockResponse(body: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("TokenAuthProvider", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("constructor", () => {
		it("should create instance with required parameters", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			expect(provider).toBeInstanceOf(TokenAuthProvider);
			expect(provider.getToken()).toBe("");
		});

		it("should accept initial token", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass",
				"initial_token_123"
			);

			expect(provider.getToken()).toBe("initial_token_123");
		});
	});

	describe("getType", () => {
		it("should return 'token'", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			expect(provider.getType()).toBe("token");
		});
	});

	describe("getToken", () => {
		it("should return the current token", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass",
				"my_token"
			);

			expect(provider.getToken()).toBe("my_token");
		});

		it("should return empty string if no token set", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			expect(provider.getToken()).toBe("");
		});
	});

	describe("isTokenExpired", () => {
		it("should return true if no token expiry set", () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass",
				"token"
			);

			expect(provider.isTokenExpired()).toBe(true);
		});

		it("should return true if token expired (past expiry date)", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			// Mock a token response with expiry in the past
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token",
					expires_in: -100 // Already expired
				})
			);

			await provider.refreshToken();
			expect(provider.isTokenExpired()).toBe(true);
		});

		it("should return true if within 5-minute buffer of expiry", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			// Mock a token response expiring in 4 minutes (within 5 min buffer)
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token",
					expires_in: 240 // 4 minutes
				})
			);

			await provider.refreshToken();
			expect(provider.isTokenExpired()).toBe(true);
		});

		it("should return false if token is still valid (outside buffer)", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			// Mock a token response expiring in 10 minutes (outside 5 min buffer)
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token",
					expires_in: 600 // 10 minutes
				})
			);

			await provider.refreshToken();
			expect(provider.isTokenExpired()).toBe(false);
		});
	});

	describe("isValid", () => {
		it("should return false if no token", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			expect(await provider.isValid()).toBe(false);
		});

		it("should return false if token exists but no expiry set", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass",
				"some_token"
			);

			expect(await provider.isValid()).toBe(false);
		});

		it("should return true if token exists and not expired", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "valid_token",
					expires_in: 3600 // 1 hour
				})
			);

			await provider.refreshToken();
			expect(await provider.isValid()).toBe(true);
		});
	});

	describe("refreshToken", () => {
		it("should call ServiceNow oauth_token.do endpoint", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"test_user",
				"test_pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token_123",
					expires_in: 3600
				})
			);

			await provider.refreshToken();

			expect(request).toHaveBeenCalledTimes(1);
			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/oauth_token.do");
		});

		it("should use POST method with form data", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"test_user",
				"test_pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token",
					expires_in: 3600
				})
			);

			await provider.refreshToken();

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("POST");
			expect(requestOptions.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
		});

		it("should include grant_type, username, and password in body", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"test_user",
				"test_pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_token",
					expires_in: 3600
				})
			);

			await provider.refreshToken();

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=password");
			expect(requestOptions.body).toContain("username=test_user");
			expect(requestOptions.body).toContain("password=test_pass");
		});

		it("should update token and return it", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "refreshed_token_xyz",
					expires_in: 3600
				})
			);

			const result = await provider.refreshToken();

			expect(result).toBe("refreshed_token_xyz");
			expect(provider.getToken()).toBe("refreshed_token_xyz");
		});

		it("should throw error on failed refresh (4xx status)", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce({
				statusCode: 401,
				body: { json: vi.fn().mockResolvedValue({ error: "invalid_credentials" }) }
			});

			await expect(provider.refreshToken()).rejects.toThrow(
				"ServiceNow token refresh failed: 401"
			);
		});

		it("should throw error on failed refresh (5xx status)", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce({
				statusCode: 500,
				body: { json: vi.fn().mockResolvedValue({ error: "server_error" }) }
			});

			await expect(provider.refreshToken()).rejects.toThrow(
				"ServiceNow token refresh failed: 500"
			);
		});

		it("should handle network errors", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockRejectedValueOnce(new Error("Network timeout"));

			await expect(provider.refreshToken()).rejects.toThrow("Network timeout");
		});
	});

	describe("getAuthHeaders", () => {
		it("should return Bearer token header", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "auth_token_456",
					expires_in: 3600
				})
			);

			const headers = await provider.getAuthHeaders();

			expect(headers).toHaveProperty("Authorization");
			expect(headers.Authorization).toBe("Bearer auth_token_456");
		});

		it("should auto-refresh if no token exists", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "fresh_token",
					expires_in: 3600
				})
			);

			await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(1);
		});

		it("should auto-refresh if token is expired", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			// First call - get initial token with short expiry
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "short_lived_token",
					expires_in: 60 // 1 minute - within 5 min buffer
				})
			);

			await provider.getAuthHeaders();

			// Second call should refresh because token is "expired" (within buffer)
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "refreshed_token",
					expires_in: 3600
				})
			);

			const headers = await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(2);
			expect(headers.Authorization).toBe("Bearer refreshed_token");
		});

		it("should not refresh if token is still valid", async () => {
			const provider = new TokenAuthProvider(
				"https://test.service-now.com",
				"user",
				"pass"
			);

			// Get initial token with long expiry
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "long_lived_token",
					expires_in: 7200 // 2 hours
				})
			);

			await provider.getAuthHeaders();

			// Second call should reuse token
			const headers = await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(1);
			expect(headers.Authorization).toBe("Bearer long_lived_token");
		});
	});
});
