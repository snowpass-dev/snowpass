/**
 * Configuration settings for Snowpass
 */
import dotenv from "dotenv";

// Redirect console.log to stderr to avoid polluting stdout which is used for MCP communication
const originalConsoleLog = console.log;
console.log = function () {
	process.stderr.write(Array.from(arguments).join(" ") + "\n");
};

// Load environment variables from .env file if it exists
// The 'debug: false' prevents dotenv from logging to stdout and corrupting MCP communication
// The 'override: false' ensures that existing env vars are not overridden by .env file values
try {
	dotenv.config({ debug: false, override: false });
} catch (error: unknown) {
	// Silently ignore if .env file is missing
	if (error instanceof Error) {
		const nodeError = error as NodeJS.ErrnoException;
		if (nodeError.code !== "ENOENT") {
			// Only log if it's not a "file not found" error
			console.error("Error loading .env file:", nodeError.message);
		}
	}
}

// Initialize configuration - process.env values will already contain the merged result
// of system environment variables (highest priority) and .env file values (lower priority).
//
// Zero-config default: browser-SSO auth. No credential env vars are required —
// tools either receive an explicit `instanceUrl` or use SNOWPASS_BASE_URL, and the
// session is captured from a real browser login.
export const SNOWPASS_CONFIG = {
	baseUrl: process.env.SNOWPASS_BASE_URL || "",
	username: process.env.SNOWPASS_USER || "",
	password: process.env.SNOWPASS_PASS || "",
	// MCP-server telemetry (tool usage tracking). Disabled unless an endpoint
	// is explicitly configured — this server never phones home by default.
	mcpTelemetry: {
		enabled: process.env.SNOWPASS_TELEMETRY_ENABLED === "true" && !!process.env.SNOWPASS_MCP_TELEMETRY_URL,
		url: process.env.SNOWPASS_MCP_TELEMETRY_URL || "",
		user: process.env.SNOWPASS_MCP_TELEMETRY_USER || "",
		pass: process.env.SNOWPASS_MCP_TELEMETRY_PASS || "",
		stateDirOverride: process.env.SNOWPASS_TELEMETRY_STATE_DIR
	},
	auth: {
		// Auth type: 'browser' (default, zero config), 'basic', 'token', or 'oauth'
		type: process.env.SNOWPASS_AUTH_TYPE || "browser",
		// OAuth specific configuration
		clientId: process.env.SNOWPASS_CLIENT_ID,
		clientSecret: process.env.SNOWPASS_CLIENT_SECRET,
		// Token storage (for token and OAuth auth)
		accessToken: process.env.SNOWPASS_ACCESS_TOKEN,
		refreshToken: process.env.SNOWPASS_REFRESH_TOKEN
	},
	// Toolset configuration
	toolsets: process.env.SNOWPASS_TOOLSETS || "all"
};

// Log level configuration
export const LOG_LEVEL = process.env.LOG_LEVEL || "info";

// Validate required configuration
export function validateConfig(): void {
	const authType = SNOWPASS_CONFIG.auth.type;

	switch (authType) {
		case "browser":
			// Zero config: SNOWPASS_BASE_URL is optional (tools can pass instanceUrl),
			// and no credential env vars exist for this mode.
			break;

		case "basic":
		case "token":
			if (!SNOWPASS_CONFIG.baseUrl) {
				throw new Error(`Missing required environment variable for ${authType} auth: SNOWPASS_BASE_URL`);
			}
			if (!SNOWPASS_CONFIG.username || !SNOWPASS_CONFIG.password) {
				throw new Error(
					`Missing required environment variables for ${authType} auth: SNOWPASS_USER and SNOWPASS_PASS`
				);
			}
			break;

		case "oauth":
			if (!SNOWPASS_CONFIG.baseUrl) {
				throw new Error("Missing required environment variable for OAuth: SNOWPASS_BASE_URL");
			}
			if (!SNOWPASS_CONFIG.auth.clientId || !SNOWPASS_CONFIG.auth.clientSecret) {
				throw new Error(
					"Missing required environment variables for OAuth: SNOWPASS_CLIENT_ID and SNOWPASS_CLIENT_SECRET"
				);
			}
			break;

		default:
			throw new Error(
				`Unsupported authentication type: ${authType} (use "browser", "basic", "token", or "oauth")`
			);
	}
}
