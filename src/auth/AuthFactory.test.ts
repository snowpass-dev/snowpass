/**
 * AuthFactory unit tests
 */
import { describe, it, expect } from "vitest";
import { AuthFactory, AuthType, AuthConfig } from "./AuthFactory.js";
import { BasicAuthProvider } from "./methods/BasicAuthProvider.js";
import { TokenAuthProvider } from "./methods/TokenAuthProvider.js";
import { OAuthProvider } from "./methods/OAuthProvider.js";

describe("AuthFactory", () => {
	describe("createAuthProvider", () => {
		describe("Basic authentication", () => {
			it("should create BasicAuthProvider with valid config", () => {
				const config: AuthConfig = {
					type: AuthType.BASIC,
					baseUrl: "https://test.service-now.com",
					username: "testuser",
					password: "testpass"
				};

				const provider = AuthFactory.createAuthProvider(config);
				expect(provider).toBeInstanceOf(BasicAuthProvider);
				expect(provider.getType()).toBe("basic");
			});

			it("should throw error when username is missing for basic auth", () => {
				const config: AuthConfig = {
					type: AuthType.BASIC,
					baseUrl: "https://test.service-now.com",
					password: "testpass"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Username and password are required for basic authentication"
				);
			});

			it("should throw error when password is missing for basic auth", () => {
				const config: AuthConfig = {
					type: AuthType.BASIC,
					baseUrl: "https://test.service-now.com",
					username: "testuser"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Username and password are required for basic authentication"
				);
			});
		});

		describe("Token authentication", () => {
			it("should create TokenAuthProvider with valid config", () => {
				const config: AuthConfig = {
					type: AuthType.TOKEN,
					baseUrl: "https://test.service-now.com",
					username: "testuser",
					password: "testpass"
				};

				const provider = AuthFactory.createAuthProvider(config);
				expect(provider).toBeInstanceOf(TokenAuthProvider);
				expect(provider.getType()).toBe("token");
			});

			it("should create TokenAuthProvider with optional access token", () => {
				const config: AuthConfig = {
					type: AuthType.TOKEN,
					baseUrl: "https://test.service-now.com",
					username: "testuser",
					password: "testpass",
					accessToken: "existing_token"
				};

				const provider = AuthFactory.createAuthProvider(config);
				expect(provider).toBeInstanceOf(TokenAuthProvider);
			});

			it("should throw error when baseUrl is missing for token auth", () => {
				const config: AuthConfig = {
					type: AuthType.TOKEN,
					baseUrl: "",
					username: "testuser",
					password: "testpass"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Base URL, username, and password are required for token authentication"
				);
			});

			it("should throw error when username is missing for token auth", () => {
				const config: AuthConfig = {
					type: AuthType.TOKEN,
					baseUrl: "https://test.service-now.com",
					password: "testpass"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Base URL, username, and password are required for token authentication"
				);
			});
		});

		describe("OAuth authentication", () => {
			it("should create OAuthProvider with valid config", () => {
				const config: AuthConfig = {
					type: AuthType.OAUTH,
					baseUrl: "https://test.service-now.com",
					clientId: "test_client_id",
					clientSecret: "test_client_secret"
				};

				const provider = AuthFactory.createAuthProvider(config);
				expect(provider).toBeInstanceOf(OAuthProvider);
				expect(provider.getType()).toBe("oauth");
			});

			it("should create OAuthProvider with optional tokens", () => {
				const config: AuthConfig = {
					type: AuthType.OAUTH,
					baseUrl: "https://test.service-now.com",
					clientId: "test_client_id",
					clientSecret: "test_client_secret",
					accessToken: "existing_access_token",
					refreshToken: "existing_refresh_token"
				};

				const provider = AuthFactory.createAuthProvider(config);
				expect(provider).toBeInstanceOf(OAuthProvider);
			});

			it("should throw error when baseUrl is missing for OAuth", () => {
				const config: AuthConfig = {
					type: AuthType.OAUTH,
					baseUrl: "",
					clientId: "test_client_id",
					clientSecret: "test_client_secret"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Base URL, client ID, and client secret are required for OAuth authentication"
				);
			});

			it("should throw error when clientId is missing for OAuth", () => {
				const config: AuthConfig = {
					type: AuthType.OAUTH,
					baseUrl: "https://test.service-now.com",
					clientSecret: "test_client_secret"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Base URL, client ID, and client secret are required for OAuth authentication"
				);
			});

			it("should throw error when clientSecret is missing for OAuth", () => {
				const config: AuthConfig = {
					type: AuthType.OAUTH,
					baseUrl: "https://test.service-now.com",
					clientId: "test_client_id"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Base URL, client ID, and client secret are required for OAuth authentication"
				);
			});
		});

		describe("Unsupported authentication type", () => {
			it("should throw error for unsupported auth type", () => {
				const config = {
					type: "unsupported" as AuthType,
					baseUrl: "https://test.service-now.com"
				};

				expect(() => AuthFactory.createAuthProvider(config)).toThrow(
					"Unsupported authentication type: unsupported"
				);
			});
		});
	});
});
