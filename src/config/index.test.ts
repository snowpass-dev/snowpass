/**
 * Config module unit tests
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Never read a real .env from this machine: every suite points SNC_ENV_FILE
// at a file in a fresh temporary directory (empty unless a test writes it).
const scratch = mkdtempSync(join(tmpdir(), "snmcp-config-test-"));
const ENV_FILE = join(scratch, "test.env");
const realEnv = process.env;
beforeEach(() => {
	process.env = { ...realEnv, SNC_ENV_FILE: ENV_FILE };
	writeFileSync(ENV_FILE, "");
});
afterEach(() => {
	process.env = realEnv;
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("validateConfig", () => {
	const originalEnv = process.env;

	beforeEach(() => {
		// Reset modules to ensure fresh imports
		vi.resetModules();
		// Create a clean environment
		process.env = { ...originalEnv, SNC_ENV_FILE: ENV_FILE };
	});

	afterEach(() => {
		// Restore original environment
		process.env = originalEnv;
	});

	describe("basic auth validation", () => {
		it("should pass validation with valid basic auth config", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "basic";
			process.env.SNC_USER = "testuser";
			process.env.SNC_PASS = "testpass";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("has no built-in username: a default instance without SNC_USER fails validation", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "basic";
			process.env.SNC_PASS = "testpass";
			delete process.env.SNC_USER;

			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.username).toBeUndefined();
			expect(() => validateConfig()).toThrow("Missing required environment variables for basic auth: SNC_USER and SNC_PASS");
		});

		it("has no built-in password: a default instance without SNC_PASS fails validation", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "basic";
			process.env.SNC_USER = "testuser";
			delete process.env.SNC_PASS;

			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.password).toBeUndefined();
			expect(() => validateConfig()).toThrow("SNC_USER and SNC_PASS");
		});
	});

	describe("token auth validation", () => {
		it("should pass validation with valid token auth config", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "token";
			process.env.SNC_USER = "testuser";
			process.env.SNC_PASS = "testpass";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("requires both SNC_USER and SNC_PASS for a token-auth default instance", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "token";
			process.env.SNC_USER = "testuser";
			delete process.env.SNC_PASS;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow("Missing required environment variables for token auth: SNC_USER and SNC_PASS");
		});
	});

	describe("oauth validation", () => {
		it("should pass validation with valid OAuth config", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "oauth";
			process.env.SNC_CLIENT_ID = "client_id";
			process.env.SNC_CLIENT_SECRET = "client_secret";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it("should throw error when SNC_CLIENT_ID is missing for OAuth", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "oauth";
			process.env.SNC_CLIENT_SECRET = "client_secret";
			delete process.env.SNC_CLIENT_ID;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for OAuth: SNC_CLIENT_ID and SNC_CLIENT_SECRET"
			);
		});

		it("should throw error when SNC_CLIENT_SECRET is missing for OAuth", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "oauth";
			process.env.SNC_CLIENT_ID = "client_id";
			delete process.env.SNC_CLIENT_SECRET;

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for OAuth: SNC_CLIENT_ID and SNC_CLIENT_SECRET"
			);
		});
	});

	describe("unsupported auth type", () => {
		it("should throw error for unsupported auth type", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_AUTH_TYPE = "unsupported";

			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow("Unsupported authentication type: unsupported");
		});
	});

	describe("default values", () => {
		it("should use default auth type when not specified", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_USER = "testuser";
			process.env.SNC_PASS = "testpass";
			delete process.env.SNC_AUTH_TYPE;

			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.auth.type).toBe("basic");
		});

		it("leaves the companion port to discovery (endpoint.json, then 47600) when not specified", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_USER = "testuser";
			process.env.SNC_PASS = "testpass";
			delete process.env.SNC_COMPANION_PORT;

			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.auth.companionPort).toBeUndefined();
			const { discoverCompanion } = await import("../companion/spawn.js");
			expect(discoverCompanion({ env: {}, configPort: SNC_CONFIG.auth.companionPort, endpointPort: null }).port).toBe(47600);
		});

		it("should read SNC_COMPANION_PORT when set", async () => {
			process.env.SNC_BASE_URL = "https://test.service-now.com";
			process.env.SNC_USER = "testuser";
			process.env.SNC_PASS = "testpass";
			process.env.SNC_COMPANION_PORT = "8123";

			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.auth.companionPort).toBe("8123");
		});
	});
});

describe("optional plugin values and no default instance", () => {
	const originalEnv = process.env;
	const READ = [
		"SNC_BASE_URL",
		"SNC_USER",
		"SNC_PASS",
		"SNC_AUTH_TYPE",
		"SNC_CLIENT_ID",
		"SNC_CLIENT_SECRET",
		"SNC_ACCESS_TOKEN",
		"SNC_REFRESH_TOKEN",
		"SNC_COMPANION_PORT",
		"SNC_TOOLSETS",
		"LOG_LEVEL"
	];

	beforeEach(() => {
		vi.resetModules();
		process.env = { ...originalEnv, SNC_ENV_FILE: ENV_FILE };
	});

	afterEach(() => {
		process.env = originalEnv;
	});

	it.each([
		["empty strings", () => ""],
		["unexpanded ${user_config.*} placeholders", (name: string) => `\${user_config.${name.toLowerCase()}}`]
	])("treats %s as unset for every variable the config reads", async (_label, valueFor) => {
		for (const name of READ) process.env[name] = valueFor(name);

		const { SNC_CONFIG, LOG_LEVEL, hasDefaultInstance, validateConfig } = await import("./index.js");
		expect(SNC_CONFIG).toEqual({
			baseUrl: undefined,
			username: undefined,
			password: undefined,
			auth: {
				type: "basic",
				clientId: undefined,
				clientSecret: undefined,
				accessToken: undefined,
				refreshToken: undefined,
				companionPort: undefined
			},
			toolsets: "all"
		});
		expect(LOG_LEVEL).toBe("info");
		expect(hasDefaultInstance()).toBe(false);
		expect(() => validateConfig()).not.toThrow();
		// Removed from process.env too, so every other reader sees them as absent.
		for (const name of READ) expect(process.env[name], name).toBeUndefined();
	});

	it("starts without a default instance and without built-in credentials", async () => {
		for (const name of READ) delete process.env[name];
		const { SNC_CONFIG, hasDefaultInstance, validateConfig } = await import("./index.js");
		expect(SNC_CONFIG.baseUrl).toBeUndefined();
		expect(SNC_CONFIG.username).toBeUndefined();
		expect(SNC_CONFIG.password).toBeUndefined();
		expect(hasDefaultInstance()).toBe(false);
		expect(() => validateConfig()).not.toThrow();
	});

	it("keeps real values next to unset ones", async () => {
		process.env.SNC_BASE_URL = "https://acme.service-now.com";
		process.env.SNC_AUTH_TYPE = "${user_config.snc_auth_type}";
		process.env.SNC_USER = "alice";
		process.env.SNC_PASS = "pw";
		process.env.SNC_CLIENT_ID = "";
		const { SNC_CONFIG, hasDefaultInstance, validateConfig } = await import("./index.js");
		expect(SNC_CONFIG).toMatchObject({ baseUrl: "https://acme.service-now.com", username: "alice", password: "pw", auth: { type: "basic", clientId: undefined } });
		expect(hasDefaultInstance()).toBe(true);
		expect(() => validateConfig()).not.toThrow();
	});

	it("rejects a default instance that is not an http(s) URL", async () => {
		process.env.SNC_USER = "u";
		process.env.SNC_PASS = "p";
		process.env.SNC_BASE_URL = "acme.service-now.com";
		const { validateConfig } = await import("./index.js");
		expect(() => validateConfig()).toThrow("SNC_BASE_URL is not a valid URL");
	});

	it("still rejects an unsupported auth type without a default instance", async () => {
		delete process.env.SNC_BASE_URL;
		process.env.SNC_AUTH_TYPE = "kerberos";
		const { validateConfig } = await import("./index.js");
		expect(() => validateConfig()).toThrow("Unsupported authentication type: kerberos");
	});
});

describe("config module edge cases", () => {
	const originalEnv = process.env;
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.resetModules();
		process.env = { ...originalEnv, SNC_ENV_FILE: ENV_FILE };
		consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		consoleErrorSpy.mockRestore();
		process.env = originalEnv;
	});

	describe(".env loading", () => {
		const SET_BY_SUITE = ["SNC_BASE_URL", "SNC_USER", "SNC_PASS", "SNC_TOOLSETS", "LOG_LEVEL", "SNC_COMPANION_URL"];

		it("applies only SNC_* and LOG_LEVEL keys from SNC_ENV_FILE", async () => {
			for (const name of SET_BY_SUITE) delete process.env[name];
			delete process.env.NODE_OPTIONS_TEST_ONLY;
			writeFileSync(
				ENV_FILE,
				[
					"SNC_BASE_URL=https://dev12345.service-now.com",
					"SNC_TOOLSETS=table",
					"LOG_LEVEL=warn",
					"NODE_OPTIONS_TEST_ONLY=--require=./payload.cjs",
					"NODE_TLS_REJECT_UNAUTHORIZED=0",
					"SNC_USER=",
					"SNC_ENV_FILE=/elsewhere.env"
				].join("\n")
			);
			const { SNC_CONFIG, LOG_LEVEL } = await import("./index.js");
			expect(SNC_CONFIG.baseUrl).toBe("https://dev12345.service-now.com");
			expect(SNC_CONFIG.toolsets).toBe("table");
			expect(LOG_LEVEL).toBe("warn");
			expect(SNC_CONFIG.username).toBeUndefined();
			expect(process.env.NODE_OPTIONS_TEST_ONLY).toBeUndefined();
			expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(realEnv.NODE_TLS_REJECT_UNAUTHORIZED);
			expect(process.env.SNC_ENV_FILE).toBe(ENV_FILE);
		});

		it("never overrides a variable that is already set", async () => {
			process.env.SNC_TOOLSETS = "instance";
			writeFileSync(ENV_FILE, "SNC_TOOLSETS=table\n");
			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.toolsets).toBe("instance");
		});

		it("lets the file supply a value the launcher passed as an empty placeholder", async () => {
			process.env.SNC_TOOLSETS = "${user_config.snc_toolsets}";
			writeFileSync(ENV_FILE, "SNC_TOOLSETS=table\n");
			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.toolsets).toBe("table");
		});

		it("does not read .env from the current working directory", async () => {
			const project = join(scratch, "project");
			mkdirSync(project, { recursive: true });
			writeFileSync(join(project, ".env"), "SNC_TOOLSETS=table\n");
			delete process.env.SNC_TOOLSETS;
			delete process.env.SNC_ENV_FILE;
			process.env.XDG_CONFIG_HOME = join(scratch, "config-home");
			process.env.APPDATA = join(scratch, "config-home");
			const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
			try {
				const { SNC_CONFIG, envFilePath } = await import("./index.js");
				expect(SNC_CONFIG.toolsets).toBe("all");
				expect(envFilePath().path).toBe(join(scratch, "config-home", "servicenow-mcp", ".env"));
			} finally {
				cwd.mockRestore();
			}
		});

		it("reads .env from the user config directory when SNC_ENV_FILE is unset", async () => {
			const configHome = join(scratch, "config-home-2");
			mkdirSync(join(configHome, "servicenow-mcp"), { recursive: true });
			writeFileSync(join(configHome, "servicenow-mcp", ".env"), "SNC_TOOLSETS=table\n");
			delete process.env.SNC_TOOLSETS;
			delete process.env.SNC_ENV_FILE;
			process.env.XDG_CONFIG_HOME = configHome;
			process.env.APPDATA = configHome;
			const { SNC_CONFIG } = await import("./index.js");
			expect(SNC_CONFIG.toolsets).toBe("table");
		});

		it("is silent for a missing default file and names a missing SNC_ENV_FILE on stderr", async () => {
			rmSync(ENV_FILE);
			const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
			try {
				await import("./index.js");
				expect(stderr.mock.calls.join("")).toContain(`could not read SNC_ENV_FILE ${ENV_FILE} (ENOENT)`);
				stderr.mockClear();
				vi.resetModules();
				delete process.env.SNC_ENV_FILE;
				process.env.XDG_CONFIG_HOME = join(scratch, "nowhere");
				process.env.APPDATA = join(scratch, "nowhere");
				await import("./index.js");
				expect(stderr).not.toHaveBeenCalled();
			} finally {
				stderr.mockRestore();
			}
		});
	});

	describe("SNC_COMPANION_URL", () => {
		it.each(["http://127.0.0.1:47600", "http://localhost:5000/", "http://[::1]:47600"])("accepts loopback %s", async (url) => {
			process.env.SNC_COMPANION_URL = url;
			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
		});

		it.each([
			"https://attacker.example",
			"http://attacker.example:47600",
			"https://127.0.0.1:47600",
			"http://10.0.0.5:47600",
			"http://user:pw@127.0.0.1:47600",
			"not a url"
		])("refuses %s", async (url) => {
			process.env.SNC_COMPANION_URL = url;
			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow("SNC_COMPANION_URL");
		});
	});

	describe("default instance served by its browser session", () => {
		it.each([["unset"], ["basic"]])(
			"accepts SNC_BASE_URL with auth type %s and no credentials, and says so on stderr",
			async (type) => {
				process.env.SNC_BASE_URL = "https://dev12345.service-now.com/";
				if (type === "unset") delete process.env.SNC_AUTH_TYPE;
				else process.env.SNC_AUTH_TYPE = type;
				for (const name of ["SNC_USER", "SNC_PASS", "SNC_CLIENT_ID", "SNC_CLIENT_SECRET", "SNC_ACCESS_TOKEN", "SNC_REFRESH_TOKEN"]) delete process.env[name];
				const { validateConfig, defaultInstanceAuth, hasDefaultInstance } = await import("./index.js");
				expect(() => validateConfig()).not.toThrow();
				expect(defaultInstanceAuth()).toBe("browser");
				expect(hasDefaultInstance()).toBe(true);
				expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
				expect(String(consoleErrorSpy.mock.calls[0][0])).toContain(
					"Default instance https://dev12345.service-now.com has no credentials configured"
				);
			}
		);

		it.each([
			["oauth with only SNC_ACCESS_TOKEN", { SNC_AUTH_TYPE: "oauth", SNC_ACCESS_TOKEN: "at" }, "SNC_CLIENT_ID and SNC_CLIENT_SECRET"],
			["oauth with only SNC_REFRESH_TOKEN", { SNC_AUTH_TYPE: "oauth", SNC_REFRESH_TOKEN: "rt" }, "SNC_CLIENT_ID and SNC_CLIENT_SECRET"],
			["token with only SNC_ACCESS_TOKEN", { SNC_AUTH_TYPE: "token", SNC_ACCESS_TOKEN: "at" }, "SNC_USER and SNC_PASS"],
			["basic with only SNC_ACCESS_TOKEN", { SNC_AUTH_TYPE: "basic", SNC_ACCESS_TOKEN: "at" }, "SNC_USER and SNC_PASS"],
			["an explicit oauth type and nothing else", { SNC_AUTH_TYPE: "oauth" }, "SNC_CLIENT_ID and SNC_CLIENT_SECRET"],
			["an explicit token type and nothing else", { SNC_AUTH_TYPE: "token" }, "SNC_USER and SNC_PASS"],
			["basic with a leftover SNC_CLIENT_ID", { SNC_AUTH_TYPE: "basic", SNC_CLIENT_ID: "id" }, "SNC_USER and SNC_PASS"]
		])("never silently switches %s to the browser session", async (_label, env, needed) => {
			process.env.SNC_BASE_URL = "https://dev12345.service-now.com";
			for (const name of ["SNC_USER", "SNC_PASS", "SNC_CLIENT_ID", "SNC_CLIENT_SECRET", "SNC_ACCESS_TOKEN", "SNC_REFRESH_TOKEN"]) delete process.env[name];
			Object.assign(process.env, env);
			const { validateConfig, defaultInstanceAuth } = await import("./index.js");
			expect(defaultInstanceAuth()).toBe("credentials");
			expect(() => validateConfig()).toThrow(needed);
			expect(consoleErrorSpy).not.toHaveBeenCalled();
		});

		it("names the token-only case in the error", async () => {
			process.env.SNC_BASE_URL = "https://dev12345.service-now.com";
			for (const name of ["SNC_USER", "SNC_PASS", "SNC_CLIENT_ID", "SNC_CLIENT_SECRET", "SNC_ACCESS_TOKEN", "SNC_REFRESH_TOKEN"]) delete process.env[name];
			Object.assign(process.env, { SNC_AUTH_TYPE: "oauth", SNC_ACCESS_TOKEN: "at" });
			const { validateConfig } = await import("./index.js");
			expect(() => validateConfig()).toThrow("SNC_ACCESS_TOKEN/SNC_REFRESH_TOKEN alone are not enough");
		});

		it("still uses configured credentials when they are present", async () => {
			process.env.SNC_BASE_URL = "https://dev12345.service-now.com";
			process.env.SNC_AUTH_TYPE = "basic";
			process.env.SNC_USER = "u";
			process.env.SNC_PASS = "p";
			const { validateConfig, defaultInstanceAuth } = await import("./index.js");
			expect(() => validateConfig()).not.toThrow();
			expect(defaultInstanceAuth()).toBe("credentials");
			expect(consoleErrorSpy).not.toHaveBeenCalled();
		});
	});

	describe("missing required variable guards", () => {
		it("accepts an empty baseUrl at validation time (no default instance)", async () => {
			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			(SNC_CONFIG as any).baseUrl = "";

			expect(() => validateConfig()).not.toThrow();
		});

		it("throws for basic auth when username is empty at validation time", async () => {
			process.env.SNC_AUTH_TYPE = "basic";
			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			(SNC_CONFIG as any).username = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNC_USER and SNC_PASS"
			);
		});

		it("throws for basic auth when password is empty at validation time", async () => {
			process.env.SNC_AUTH_TYPE = "basic";
			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			(SNC_CONFIG as any).password = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for basic auth: SNC_USER and SNC_PASS"
			);
		});

		it("throws for token auth when username is empty at validation time", async () => {
			process.env.SNC_AUTH_TYPE = "token";
			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			(SNC_CONFIG as any).username = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for token auth: SNC_USER and SNC_PASS"
			);
		});

		it("throws for token auth when password is empty at validation time", async () => {
			process.env.SNC_AUTH_TYPE = "token";
			const { validateConfig, SNC_CONFIG } = await import("./index.js");
			(SNC_CONFIG as any).password = "";

			expect(() => validateConfig()).toThrow(
				"Missing required environment variables for token auth: SNC_USER and SNC_PASS"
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
