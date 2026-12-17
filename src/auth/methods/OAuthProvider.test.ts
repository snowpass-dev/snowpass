/**
 * OAuthProvider unit tests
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
import { OAuthProvider } from "./OAuthProvider.js";

function createMockResponse(body: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("OAuthProvider", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("constructor", () => {
		it("should create instance with required parameters", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			expect(provider).toBeInstanceOf(OAuthProvider);
			expect(provider.getAccessToken()).toBe("");
			expect(provider.getRefreshToken()).toBe("");
		});

		it("should accept initial access token", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"initial_access_token"
			);

			expect(provider.getAccessToken()).toBe("initial_access_token");
		});

		it("should accept initial access and refresh tokens", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access_token",
				"refresh_token"
			);

			expect(provider.getAccessToken()).toBe("access_token");
			expect(provider.getRefreshToken()).toBe("refresh_token");
		});

		it("should accept username and password for password grant", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				undefined,
				undefined,
				"username",
				"password"
			);

			expect(provider.getAccessToken()).toBe("");
		});
	});

	describe("getType", () => {
		it("should return 'oauth'", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			expect(provider.getType()).toBe("oauth");
		});
	});

	describe("getter methods", () => {
		it("getClientId should return client ID", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"my_client_id",
				"my_client_secret"
			);

			expect(provider.getClientId()).toBe("my_client_id");
		});

		it("getClientSecret should return client secret", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"my_client_id",
				"my_client_secret"
			);

			expect(provider.getClientSecret()).toBe("my_client_secret");
		});

		it("getAccessToken should return access token", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"my_access_token"
			);

			expect(provider.getAccessToken()).toBe("my_access_token");
		});

		it("getRefreshToken should return refresh token", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access",
				"my_refresh_token"
			);

			expect(provider.getRefreshToken()).toBe("my_refresh_token");
		});
	});

	describe("isAccessTokenExpired", () => {
		it("should return true if no token expiry set", () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access_token"
			);

			expect(provider.isAccessTokenExpired()).toBe(true);
		});

		it("should return true if within 5-minute buffer of expiry", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "token",
					expires_in: 240 // 4 minutes - within 5 min buffer
				})
			);

			await provider.obtainTokensWithClientCredentials();
			expect(provider.isAccessTokenExpired()).toBe(true);
		});

		it("should return false if token is still valid (outside buffer)", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "token",
					expires_in: 600 // 10 minutes
				})
			);

			await provider.obtainTokensWithClientCredentials();
			expect(provider.isAccessTokenExpired()).toBe(false);
		});
	});

	describe("isValid", () => {
		it("should return false if no access token", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			expect(await provider.isValid()).toBe(false);
		});

		it("should return false if access token exists but no expiry", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"some_token"
			);

			expect(await provider.isValid()).toBe(false);
		});

		it("should return true if access token exists and not expired", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "valid_token",
					expires_in: 3600
				})
			);

			await provider.obtainTokensWithClientCredentials();
			expect(await provider.isValid()).toBe(true);
		});
	});

	describe("obtainTokensWithPasswordGrant", () => {
		it("should call oauth_token.do with password grant type", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "pwd_grant_token",
					refresh_token: "pwd_refresh_token",
					expires_in: 3600
				})
			);

			await provider.obtainTokensWithPasswordGrant("user", "pass");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/oauth_token.do");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=password");
			expect(requestOptions.body).toContain("username=user");
			expect(requestOptions.body).toContain("password=pass");
			expect(requestOptions.body).toContain("client_id=client_id");
			expect(requestOptions.body).toContain("client_secret=client_secret");
		});

		it("should update access token and refresh token", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_access_token",
					refresh_token: "new_refresh_token",
					expires_in: 3600
				})
			);

			const result = await provider.obtainTokensWithPasswordGrant("user", "pass");

			expect(result).toBe("new_access_token");
			expect(provider.getAccessToken()).toBe("new_access_token");
			expect(provider.getRefreshToken()).toBe("new_refresh_token");
		});

		it("should handle response without refresh token", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "access_only",
					expires_in: 3600
				})
			);

			await provider.obtainTokensWithPasswordGrant("user", "pass");

			expect(provider.getAccessToken()).toBe("access_only");
			expect(provider.getRefreshToken()).toBe("");
		});

		it("should throw error on failed request", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce({
				statusCode: 401,
				body: { json: vi.fn().mockResolvedValue({ error: "invalid_grant" }) }
			});

			await expect(
				provider.obtainTokensWithPasswordGrant("user", "wrong_pass")
			).rejects.toThrow("ServiceNow OAuth token acquisition failed: 401");
		});
	});

	describe("obtainTokensWithClientCredentials", () => {
		it("should call oauth_token.do with client_credentials grant type", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "cc_token",
					expires_in: 3600
				})
			);

			await provider.obtainTokensWithClientCredentials();

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=client_credentials");
			expect(requestOptions.body).toContain("client_id=client_id");
			expect(requestOptions.body).toContain("client_secret=client_secret");
			expect(requestOptions.body).not.toContain("username=");
			expect(requestOptions.body).not.toContain("password=");
		});

		it("should update access token", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "cc_access_token",
					expires_in: 3600
				})
			);

			const result = await provider.obtainTokensWithClientCredentials();

			expect(result).toBe("cc_access_token");
			expect(provider.getAccessToken()).toBe("cc_access_token");
		});

		it("should throw error on failed request", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"invalid_client",
				"invalid_secret"
			);

			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: { json: vi.fn().mockResolvedValue({ error: "invalid_client" }) }
			});

			await expect(provider.obtainTokensWithClientCredentials()).rejects.toThrow(
				"ServiceNow OAuth client credentials grant failed: 400"
			);
		});
	});

	describe("refreshAccessToken", () => {
		it("should use refresh token when available", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"old_access",
				"valid_refresh_token"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "refreshed_access_token",
					refresh_token: "new_refresh_token",
					expires_in: 3600
				})
			);

			const result = await provider.refreshAccessToken();

			expect(result).toBe("refreshed_access_token");
			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=refresh_token");
			expect(requestOptions.body).toContain("refresh_token=valid_refresh_token");
		});

		it("should fallback to password grant when no refresh token but username/password provided", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				undefined,
				undefined,
				"user",
				"pass"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "pwd_grant_token",
					expires_in: 3600
				})
			);

			await provider.refreshAccessToken();

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=password");
		});

		it("should fallback to client credentials when no refresh token and no username/password", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "cc_token",
					expires_in: 3600
				})
			);

			await provider.refreshAccessToken();

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toContain("grant_type=client_credentials");
		});

		it("should fallback to password grant when refresh token is invalid", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access",
				"invalid_refresh_token",
				"user",
				"pass"
			);

			// First call with refresh token fails
			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: { json: vi.fn().mockResolvedValue({ error: "invalid_grant" }) }
			});

			// Fallback to password grant succeeds
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "fallback_token",
					expires_in: 3600
				})
			);

			const result = await provider.refreshAccessToken();

			expect(result).toBe("fallback_token");
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error when refresh fails and no fallback available", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access",
				"invalid_refresh_token"
				// No username/password fallback
			);

			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: { json: vi.fn().mockResolvedValue({ error: "invalid_grant" }) }
			});

			await expect(provider.refreshAccessToken()).rejects.toThrow(
				"ServiceNow OAuth token refresh failed: 400"
			);
		});

		it("should update refresh token if new one is provided", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"old_access",
				"old_refresh"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "new_access",
					refresh_token: "rotated_refresh",
					expires_in: 3600
				})
			);

			await provider.refreshAccessToken();

			expect(provider.getRefreshToken()).toBe("rotated_refresh");
		});
	});

	describe("getAuthHeaders", () => {
		it("should return Bearer token header", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "header_token",
					expires_in: 3600
				})
			);

			const headers = await provider.getAuthHeaders();

			expect(headers).toHaveProperty("Authorization");
			expect(headers.Authorization).toBe("Bearer header_token");
		});

		it("should auto-refresh if no access token exists", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "auto_refreshed_token",
					expires_in: 3600
				})
			);

			await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(1);
		});

		it("should auto-refresh if access token is expired", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			// First call - get token with short expiry
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "short_lived",
					expires_in: 60 // 1 minute - within 5 min buffer
				})
			);

			await provider.getAuthHeaders();

			// Second call should refresh
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "refreshed",
					expires_in: 3600
				})
			);

			const headers = await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(2);
			expect(headers.Authorization).toBe("Bearer refreshed");
		});

		it("should not refresh if token is still valid", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					access_token: "long_lived_token",
					expires_in: 7200 // 2 hours
				})
			);

			await provider.getAuthHeaders();

			const headers = await provider.getAuthHeaders();

			expect(request).toHaveBeenCalledTimes(1);
			expect(headers.Authorization).toBe("Bearer long_lived_token");
		});
	});

	describe("error handling", () => {
		it("should handle network errors in password grant", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockRejectedValueOnce(new Error("Connection refused"));

			await expect(
				provider.obtainTokensWithPasswordGrant("user", "pass")
			).rejects.toThrow("Connection refused");
		});

		it("should handle network errors in client credentials", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret"
			);

			(request as Mock).mockRejectedValueOnce(new Error("Timeout"));

			await expect(provider.obtainTokensWithClientCredentials()).rejects.toThrow(
				"Timeout"
			);
		});

		it("should handle network errors in refresh", async () => {
			const provider = new OAuthProvider(
				"https://test.service-now.com",
				"client_id",
				"client_secret",
				"access",
				"refresh"
			);

			(request as Mock).mockRejectedValueOnce(new Error("Network error"));

			await expect(provider.refreshAccessToken()).rejects.toThrow("Network error");
		});
	});
});
