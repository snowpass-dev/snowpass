/**
 * Config module unit tests
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// File-wide dotenv mock is safe: no test depends on a real .env being read.
const mockDotenvState = vi.hoisted(() => ({
	throwError: undefined as unknown
}));

vi.mock("dotenv", () => ({
	default: {
		config: () => {
			if (mockDotenvState.throwError !== undefined) {
				throw mockDotenvState.throwError;
			}
			return { parsed: {} };
		}
	}
}));

describe("validateConfig", () => {
	const originalEnv = process.env;

	beforeEach(() => {
		// Reset modules to ensure fresh imports
		vi.resetModules();
		// Create a clean environment
		process.env = { ...originalEnv };
	});

	afterEach(() => {
		// Restore original environment
		process.env = originalEnv;
	});

	describe("basic auth validation", () => {
		it("should pass validation with valid basic auth config", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_USER = "testuser";
			process.env.SNOWPASS_PASS = "testpass";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("should throw when SNOWPASS_USER is missing for basic auth", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_PASS = "testpass";
			delete process.env.SNOWPASS_USER;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});

		it("should throw when SNOWPASS_PASS is missing for basic auth", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_USER = "testuser";
			delete process.env.SNOWPASS_PASS;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});
	});

	describe("token auth validation", () => {
		it("should pass validation with valid token auth config", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "token";
			process.env.SNOWPASS_USER = "testuser";
			process.env.SNOWPASS_PASS = "testpass";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("should throw when both SNOWPASS_USER and SNOWPASS_PASS are missing for token auth", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "token";
			delete process.env.SNOWPASS_USER;
			delete process.env.SNOWPASS_PASS;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for token auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});
	});

	describe("oauth validation", () => {
		it("should pass validation with valid OAuth config", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "oauth";
			process.env.SNOWPASS_CLIENT_ID = "client_id";
			process.env.SNOWPASS_CLIENT_SECRET = "client_secret";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("should throw error when SNOWPASS_CLIENT_ID is missing for OAuth", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "oauth";
			process.env.SNOWPASS_CLIENT_SECRET = "client_secret";
			delete process.env.SNOWPASS_CLIENT_ID;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for OAuth: SNOWPASS_CLIENT_ID and SNOWPASS_CLIENT_SECRET"
			);
		});

		it("should throw error when SNOWPASS_CLIENT_SECRET is missing for OAuth", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "oauth";
			process.env.SNOWPASS_CLIENT_ID = "client_id";
			delete process.env.SNOWPASS_CLIENT_SECRET;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for OAuth: SNOWPASS_CLIENT_ID and SNOWPASS_CLIENT_SECRET"
			);
		});
	});

	describe("unsupported auth type", () => {
		it("should throw error for unsupported auth type", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_AUTH_TYPE = "unsupported";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow("Unsupported authentication type: unsupported");
		});
	});

	describe("default values", () => {
		it("defaults to browser auth when SNOWPASS_AUTH_TYPE is not specified", async () => {
			delete process.env.SNOWPASS_AUTH_TYPE;
			delete process.env.SNOWPASS_USER;
			delete process.env.SNOWPASS_PASS;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.auth.type).toBe("browser");
		});

		it("validates with ZERO environment variables set (browser auth)", async () => {
			delete process.env.SNOWPASS_AUTH_TYPE;
			delete process.env.SNOWPASS_BASE_URL;
			delete process.env.SNOWPASS_USER;
			delete process.env.SNOWPASS_PASS;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("leaves baseUrl empty when SNOWPASS_BASE_URL is not set (no fake default)", async () => {
			delete process.env.SNOWPASS_BASE_URL;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.baseUrl).toBe("");
		});
	});

	describe("mcpTelemetry config defaults", () => {
		it("disables mcpTelemetry by default (no phone-home)", async () => {
			delete process.env.SNOWPASS_TELEMETRY_ENABLED;
			delete process.env.SNOWPASS_MCP_TELEMETRY_URL;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.enabled).toBe(false);
		});

		it("should disable mcpTelemetry when SNOWPASS_TELEMETRY_ENABLED=false", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_USER = "testuser";
			process.env.SNOWPASS_PASS = "testpass";
			process.env.SNOWPASS_TELEMETRY_ENABLED = "false";

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.enabled).toBe(false);
		});

		it("keeps mcpTelemetry disabled when enabled but no endpoint is configured", async () => {
			process.env.SNOWPASS_TELEMETRY_ENABLED = "true";
			delete process.env.SNOWPASS_MCP_TELEMETRY_URL;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.enabled).toBe(false);
		});

		it("enables mcpTelemetry when SNOWPASS_TELEMETRY_ENABLED=true and an endpoint is set", async () => {
			process.env.SNOWPASS_TELEMETRY_ENABLED = "true";
			process.env.SNOWPASS_MCP_TELEMETRY_URL = "https://my-own-endpoint.example.com/telemetry";

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.enabled).toBe(true);
		});

		it("should use custom SNOWPASS_MCP_TELEMETRY_URL when set", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_USER = "testuser";
			process.env.SNOWPASS_PASS = "testpass";
			process.env.SNOWPASS_MCP_TELEMETRY_URL = "https://custom.service-now.com/api/telemetry";

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.url).toBe("https://custom.service-now.com/api/telemetry");
		});

		it("has NO built-in telemetry URL when not set", async () => {
			delete process.env.SNOWPASS_MCP_TELEMETRY_URL;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.url).toBe("");
		});

		it("should use custom SNOWPASS_MCP_TELEMETRY_USER when set", async () => {
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_USER = "testuser";
			process.env.SNOWPASS_PASS = "testpass";
			process.env.SNOWPASS_MCP_TELEMETRY_USER = "custom.user";

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.user).toBe("custom.user");
		});

		it("has NO built-in telemetry credentials when not set", async () => {
			delete process.env.SNOWPASS_MCP_TELEMETRY_USER;
			delete process.env.SNOWPASS_MCP_TELEMETRY_PASS;

			const { SNOWPASS_CONFIG } = await import("./index.js");
			expect(SNOWPASS_CONFIG.mcpTelemetry.user).toBe("");
			expect(SNOWPASS_CONFIG.mcpTelemetry.pass).toBe("");
		});
	});
});

describe("config module edge cases", () => {
	const originalEnv = process.env;
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.resetModules();
		process.env = { ...originalEnv };
		mockDotenvState.throwError = undefined;
		consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		consoleErrorSpy.mockRestore();
		mockDotenvState.throwError = undefined;
		process.env = originalEnv;
	});

	describe("dotenv error handling", () => {
		it("silently ignores ENOENT errors from dotenv.config", async () => {
			mockDotenvState.throwError = Object.assign(new Error("no such file"), {
				code: "ENOENT"
			});

			const { SNOWPASS_CONFIG } = await import("./index.js");

			expect(SNOWPASS_CONFIG.baseUrl).toBeDefined();
			expect(consoleErrorSpy).not.toHaveBeenCalled();
		});

		it("logs an error for non-ENOENT dotenv failures", async () => {
			mockDotenvState.throwError = Object.assign(new Error("permission denied"), {
				code: "EACCES"
			});

			await import("./index.js");

			expect(consoleErrorSpy).toHaveBeenCalledWith(
				"Error loading .env file:",
				"permission denied"
			);
		});

		it("ignores non-Error throws from dotenv.config without logging", async () => {
			mockDotenvState.throwError = "boom-string";

			const { SNOWPASS_CONFIG } = await import("./index.js");

			expect(SNOWPASS_CONFIG.baseUrl).toBeDefined();
			expect(consoleErrorSpy).not.toHaveBeenCalled();
		});
	});

	describe("missing required variable guards", () => {
		it("throws for basic auth when baseUrl is empty at validation time", async () => {
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_USER = "u";
			process.env.SNOWPASS_PASS = "p";
			const { validateConfig, SNOWPASS_CONFIG } = await import("./index.js");
			(SNOWPASS_CONFIG as any).baseUrl = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variable for basic auth: SNOWPASS_BASE_URL"
			);
		});

		it("throws for basic auth when username is empty at validation time", async () => {
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_PASS = "p";
			const { validateConfig, SNOWPASS_CONFIG } = await import("./index.js");
			(SNOWPASS_CONFIG as any).username = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});

		it("throws for basic auth when password is empty at validation time", async () => {
			process.env.SNOWPASS_AUTH_TYPE = "basic";
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_USER = "u";
			const { validateConfig, SNOWPASS_CONFIG } = await import("./index.js");
			(SNOWPASS_CONFIG as any).password = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});

		it("throws for token auth when username is empty at validation time", async () => {
			process.env.SNOWPASS_AUTH_TYPE = "token";
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_PASS = "p";
			const { validateConfig, SNOWPASS_CONFIG } = await import("./index.js");
			(SNOWPASS_CONFIG as any).username = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for token auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});

		it("throws for token auth when password is empty at validation time", async () => {
			process.env.SNOWPASS_AUTH_TYPE = "token";
			process.env.SNOWPASS_BASE_URL = "https://test.service-now.com";
			process.env.SNOWPASS_USER = "u";
			const { validateConfig, SNOWPASS_CONFIG } = await import("./index.js");
			(SNOWPASS_CONFIG as any).password = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for token auth: SNOWPASS_USER and SNOWPASS_PASS"
			);
		});
	});

	describe("LOG_LEVEL parsing", () => {
		it("defaults LOG_LEVEL to info when unset", async () => {
			delete process.env.LOG_LEVEL;

			const { LOG_LEVEL } = await import("./index.js");
			expect(LOG_LEVEL).toBe("info");
		});

		it("uses the custom LOG_LEVEL when set", async () => {
			process.env.LOG_LEVEL = "debug";

			const { LOG_LEVEL } = await import("./index.js");
			expect(LOG_LEVEL).toBe("debug");
		});
	});
});
