/**
 * Configuration settings for the ServiceNow MCP server
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import dotenv from "dotenv";
import { getConfigDir } from "../utils/xdgPaths.js";
import {
	defaultInstanceAuth as defaultInstanceAuthOf,
	defaultInstanceCredentials,
	isServerEnvName,
	isUnsetEnvValue,
	parseCompanionUrl,
	readEnv,
	sanitizeServerEnv
} from "./env.js";

export {
	isServerEnvName,
	isUnsetEnvValue,
	parseCompanionUrl,
	readEnv,
	sanitizeServerEnv
} from "./env.js";

// Redirect console.log to stderr to avoid polluting stdout which is used for MCP communication
const originalConsoleLog = console.log;
console.log = function () {
	process.stderr.write(Array.from(arguments).join(" ") + "\n");
};

/**
 * The .env file this process reads: SNC_ENV_FILE when set, else `.env` in the
 * user config directory (POSIX `${XDG_CONFIG_HOME:-~/.config}/servicenow-mcp`,
 * Windows `%APPDATA%\servicenow-mcp`). Never the current working directory:
 * MCP clients start stdio servers in the open project, which may not be trusted.
 */
export function envFilePath(env: NodeJS.ProcessEnv = process.env): {
	path: string;
	explicit: boolean;
} {
	const explicit = readEnv("SNC_ENV_FILE", env)?.trim();
	if (explicit) return { path: path.resolve(explicit), explicit: true };
	return { path: path.join(getConfigDir("servicenow-mcp"), ".env"), explicit: false };
}

/**
 * Apply the .env file to `env`: only SNC_* keys and LOG_LEVEL, and never a
 * variable that is already set (the real environment always wins). Values
 * that mean "unset" (blank or an unexpanded placeholder) are skipped. A
 * missing default file is silent; a missing SNC_ENV_FILE or an unreadable file
 * gets one stderr line. Values are never printed. Returns the names applied.
 */
export function loadServerEnvFile(env: NodeJS.ProcessEnv = process.env): string[] {
	const file = envFilePath(env);
	let text: string;
	try {
		text = readFileSync(file.path, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		if (code !== "ENOENT" || file.explicit) {
			process.stderr.write(
				`servicenow-mcp: could not read ${file.explicit ? "SNC_ENV_FILE " : ""}${file.path} (${code ?? "error"}); continuing without it.\n`
			);
		}
		return [];
	}
	const applied: string[] = [];
	for (const [name, value] of Object.entries(dotenv.parse(text))) {
		if (!isServerEnvName(name) || name === "SNC_ENV_FILE") continue;
		if (env[name] !== undefined || isUnsetEnvValue(value)) continue;
		env[name] = value;
		applied.push(name);
	}
	return applied;
}

// Empty and unexpanded "${user_config.x}" values (Claude Code plugin userConfig)
// mean "unset": drop them first so .env can still supply them and every later
// reader of process.env sees them as absent.
sanitizeServerEnv(process.env);
loadServerEnvFile(process.env);

// Initialize configuration - process.env values will already contain the merged result
// of system environment variables (highest priority) and .env file values (lower priority).
//
// The default instance (SNC_BASE_URL) is optional: without it the server still
// starts and every tool works against instances named per call with
// instanceUrl, using credentials the browser extension stored in the
// companion. SNC_BASE_URL without credentials makes it the default instance
// served by the browser session the companion holds for it. There are no
// built-in credentials.
export const SNC_CONFIG = {
	/** Default instance for tool calls without instanceUrl; undefined when not configured. */
	baseUrl: readEnv("SNC_BASE_URL")?.trim(),
	username: readEnv("SNC_USER"),
	password: readEnv("SNC_PASS"),
	auth: {
		// Auth type: 'basic', 'token', or 'oauth'
		type: readEnv("SNC_AUTH_TYPE")?.trim().toLowerCase() || "basic",
		// OAuth specific configuration
		clientId: readEnv("SNC_CLIENT_ID"),
		clientSecret: readEnv("SNC_CLIENT_SECRET"),
		// Token storage (for token and OAuth auth)
		accessToken: readEnv("SNC_ACCESS_TOKEN"),
		refreshToken: readEnv("SNC_REFRESH_TOKEN"),
		// Local port of the companion that serves browser-captured instance
		// credentials. Unset means "discover": endpoint.json written by the running
		// companion, else DEFAULT_COMPANION_PORT (47600). SNC_COMPANION_URL, read at
		// request time, overrides both.
		companionPort: readEnv("SNC_COMPANION_PORT")
	},
	// Toolset configuration
	toolsets: readEnv("SNC_TOOLSETS") || "all"
};

// Log level configuration
export const LOG_LEVEL = readEnv("LOG_LEVEL") || "info";

/** Whether a default instance is configured (tool calls may then omit instanceUrl). */
export function hasDefaultInstance(): boolean {
	return !!SNC_CONFIG.baseUrl;
}

/** How the default instance authenticates; see defaultInstanceAuth in env.ts. */
export function defaultInstanceAuth(): "credentials" | "browser" | null {
	return defaultInstanceAuthOf(SNC_CONFIG);
}

// Validate required configuration
export function validateConfig(): void {
	const authType = SNC_CONFIG.auth.type;
	if (authType !== "basic" && authType !== "token" && authType !== "oauth") {
		throw new Error(`Unsupported authentication type: ${authType}`);
	}

	const companionUrl = readEnv("SNC_COMPANION_URL");
	if (companionUrl) parseCompanionUrl(companionUrl);

	// No default instance: nothing else to check. Calls must name instanceUrl.
	if (!SNC_CONFIG.baseUrl) return;

	let parsed: URL;
	try {
		parsed = new URL(SNC_CONFIG.baseUrl);
	} catch {
		throw new Error(`SNC_BASE_URL is not a valid URL: ${SNC_CONFIG.baseUrl}`);
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error(`SNC_BASE_URL must be an http(s) URL: ${SNC_CONFIG.baseUrl}`);
	}

	if (defaultInstanceAuth() === "browser") {
		console.error(
			`Default instance ${parsed.origin} has no credentials configured: calls without instanceUrl ` +
				`use the browser session stored by the browser extension for it.`
		);
		return;
	}
	// Credentials were intended (an explicit token/oauth type or some credential
	// variable): the provider needs its full pair; never fall back silently.
	const [firstName, first, secondName, second] = defaultInstanceCredentials(SNC_CONFIG);
	if (!first || !second) {
		const label = authType === "oauth" ? "OAuth" : `${authType} auth`;
		const tokenOnly =
			SNC_CONFIG.auth.accessToken || SNC_CONFIG.auth.refreshToken
				? ` SNC_ACCESS_TOKEN/SNC_REFRESH_TOKEN alone are not enough: ${label} also needs these to authenticate and refresh.`
				: "";
		throw new Error(
			`Missing required environment variables for ${label}: ${firstName} and ${secondName}.${tokenOnly} ` +
				`(To use the browser session stored for SNC_BASE_URL instead, unset SNC_AUTH_TYPE and every credential variable.)`
		);
	}
}
