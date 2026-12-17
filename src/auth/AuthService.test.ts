/**
 * AuthService unit tests
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { AuthService, AuthType, AuthConfig } from "./index.js";

// Mock the config module to provide test values
vi.mock("../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			clientId: "test_client_id",
			clientSecret: "test_client_secret",
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

describe("AuthService", () => {
	beforeEach(() => {
		// Reset singleton before each test
		AuthService.resetInstance();
	});

	describe("getInstance", () => {
		it("should return the same instance on subsequent calls", () => {
			const instance1 = AuthService.getInstance();
			const instance2 = AuthService.getInstance();
			expect(instance1).toBe(instance2);
		});

		it("should create instance with provided config", () => {
			const config: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://custom.service-now.com",
				username: "custom_user",
				password: "custom_pass"
			};

			const instance = AuthService.getInstance(config);
			expect(instance.getType()).toBe("basic");
		});

		it("should ignore config on subsequent calls (singleton)", () => {
			const config1: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://first.service-now.com",
				username: "first_user",
				password: "first_pass"
			};

			const config2: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://second.service-now.com",
				username: "second_user",
				password: "second_pass"
			};

			const instance1 = AuthService.getInstance(config1);
			const instance2 = AuthService.getInstance(config2);

			// Should be the same instance, config2 is ignored
			expect(instance1).toBe(instance2);
		});
	});

	describe("resetInstance", () => {
		it("should allow creating a new instance after reset", () => {
			const config1: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://first.service-now.com",
				username: "first_user",
				password: "first_pass"
			};

			const instance1 = AuthService.getInstance(config1);

			AuthService.resetInstance();

			const config2: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://second.service-now.com",
				username: "second_user",
				password: "second_pass"
			};

			const instance2 = AuthService.getInstance(config2);

			// Should be different instances
			expect(instance1).not.toBe(instance2);
		});
	});

	describe("reinitialize", () => {
		it("should reset and create new instance with new config", () => {
			const config1: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://first.service-now.com",
				username: "first_user",
				password: "first_pass"
			};

			const instance1 = AuthService.getInstance(config1);

			const config2: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://second.service-now.com",
				username: "second_user",
				password: "second_pass"
			};

			const instance2 = AuthService.reinitialize(config2);

			// Should be different instances
			expect(instance1).not.toBe(instance2);
		});

		it("should use default config when called without arguments", () => {
			AuthService.reinitialize();
			const instance = AuthService.getInstance();
			expect(instance.getType()).toBe("basic");
		});
	});

	describe("getAuthHeaders", () => {
		it("should return authentication headers from provider", async () => {
			const config: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://test.service-now.com",
				username: "testuser",
				password: "testpass"
			};

			const instance = AuthService.getInstance(config);
			const headers = await instance.getAuthHeaders();

			expect(headers).toHaveProperty("Authorization");
			expect(headers.Authorization).toMatch(/^Basic /);
		});
	});

	describe("isValid", () => {
		it("should return true for valid configuration", async () => {
			const config: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://test.service-now.com",
				username: "testuser",
				password: "testpass"
			};

			const instance = AuthService.getInstance(config);
			const isValid = await instance.isValid();

			expect(isValid).toBe(true);
		});
	});

	describe("getType", () => {
		it("should return the auth provider type", () => {
			const config: AuthConfig = {
				type: AuthType.BASIC,
				baseUrl: "https://test.service-now.com",
				username: "testuser",
				password: "testpass"
			};

			const instance = AuthService.getInstance(config);
			expect(instance.getType()).toBe("basic");
		});
	});
});
