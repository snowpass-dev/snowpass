/**
 * Environment hygiene for values a launcher passes through unconditionally.
 *
 * The Claude Code plugin maps optional userConfig fields to env as
 * `SNC_BASE_URL="${user_config.snc_base_url}"`. An unset optional field can
 * arrive as an empty string, or as that literal placeholder when the launcher
 * did not expand it. Both mean "not configured".
 */

const PLACEHOLDER = /^\$\{user_config\.[A-Za-z0-9_]+\}$/;

/** True when an env value means "not set": absent, empty/blank, or an unexpanded `${user_config.x}`. */
export function isUnsetEnvValue(value: string | undefined | null): boolean {
	if (value === undefined || value === null) return true;
	const trimmed = value.trim();
	return trimmed === "" || PLACEHOLDER.test(trimmed);
}

/** The value of `name`, or undefined when it is unset in the sense of isUnsetEnvValue. */
export function readEnv(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	const value = env[name];
	return isUnsetEnvValue(value) ? undefined : value;
}

/** Names this server reads from the environment (every SNC_* variable, plus LOG_LEVEL). */
export function isServerEnvName(name: string): boolean {
	return name.startsWith("SNC_") || name === "LOG_LEVEL";
}

/**
 * Delete server variables whose value means "unset", so every reader (and
 * dotenv, which never overrides a variable that is set) sees them as absent.
 * Returns the names removed. Values are never logged.
 */
export function sanitizeServerEnv(env: NodeJS.ProcessEnv = process.env): string[] {
	const removed: string[] = [];
	for (const name of Object.keys(env)) {
		if (isServerEnvName(name) && isUnsetEnvValue(env[name])) {
			delete env[name];
			removed.push(name);
		}
	}
	return removed;
}

/** Hostnames a companion URL may name: the loopback interface only. */
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A validated SNC_COMPANION_URL. */
export interface CompanionUrl {
	/** Origin only (scheme, host, port); any path in the input is ignored. */
	baseUrl: string;
	port: number;
}

/**
 * Validate an SNC_COMPANION_URL value. The companion holds every captured
 * browser session and the MCP sends it its token, so the URL must be plain
 * `http:` on the loopback interface (127.0.0.1, localhost or [::1]); anything
 * else throws with a message naming the variable. The value itself is
 * repeated in the message only when it parses as a URL (never credentials:
 * a URL with a user or password is refused without echoing it).
 */
export function parseCompanionUrl(raw: string): CompanionUrl {
	const value = raw.trim();
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error("SNC_COMPANION_URL is not a valid URL; use http://127.0.0.1:<port>.");
	}
	if (url.username || url.password) {
		throw new Error(
			"SNC_COMPANION_URL must not contain credentials; use http://127.0.0.1:<port>."
		);
	}
	if (url.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(url.hostname)) {
		throw new Error(
			`SNC_COMPANION_URL must be a loopback http URL (http://127.0.0.1:<port>, http://localhost:<port> ` +
				`or http://[::1]:<port>); refusing ${url.origin}. The companion holds your browser sessions ` +
				`and must run on this machine.`
		);
	}
	const port = url.port ? Number(url.port) : 80;
	return { baseUrl: url.origin, port };
}

/** The part of the server config that decides how the default instance authenticates. */
export interface DefaultInstanceSettings {
	baseUrl?: string;
	username?: string;
	password?: string;
	auth?: {
		type?: string;
		clientId?: string;
		clientSecret?: string;
		accessToken?: string;
		refreshToken?: string;
	};
}

/** The two credential variables the selected auth type needs, with their values. */
export function defaultInstanceCredentials(
	config: DefaultInstanceSettings
): [string, string | undefined, string, string | undefined] {
	return config.auth?.type === "oauth"
		? ["SNC_CLIENT_ID", config.auth.clientId, "SNC_CLIENT_SECRET", config.auth.clientSecret]
		: ["SNC_USER", config.username, "SNC_PASS", config.password];
}

/**
 * How the default instance authenticates. Pure, and kept out of
 * config/index.ts so modules that mock the config still get the real logic.
 * - `"browser"`: SNC_BASE_URL with the default auth type (basic, or none set)
 *   and no credential variable at all (SNC_USER, SNC_PASS, SNC_CLIENT_ID,
 *   SNC_CLIENT_SECRET, SNC_ACCESS_TOKEN, SNC_REFRESH_TOKEN). Calls without
 *   instanceUrl use the browser session the companion holds for that origin,
 *   exactly as if the call had named it.
 * - `"credentials"`: anything else, i.e. credentials were intended: an
 *   explicit SNC_AUTH_TYPE=token|oauth, or any credential variable. The
 *   configured provider is used; validateConfig rejects an incomplete set
 *   with a clear error instead of silently switching to the browser session.
 * - `null`: no default instance.
 */
export function defaultInstanceAuth(
	config: DefaultInstanceSettings
): "credentials" | "browser" | null {
	if (!config.baseUrl) return null;
	const type = config.auth?.type;
	if (type !== undefined && type !== "basic") return "credentials";
	const auth = config.auth ?? {};
	const anyCredential = [
		config.username,
		config.password,
		auth.clientId,
		auth.clientSecret,
		auth.accessToken,
		auth.refreshToken
	].some((value) => !!value);
	return anyCredential ? "credentials" : "browser";
}

/** The default instance's URL when a browser session serves it; otherwise undefined. */
export function browserSessionDefaultInstance(config: DefaultInstanceSettings): string | undefined {
	return defaultInstanceAuth(config) === "browser" ? config.baseUrl : undefined;
}
