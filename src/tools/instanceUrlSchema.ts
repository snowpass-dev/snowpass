/**
 * Shared input-schema fragment for the optional `instanceUrl` parameter.
 *
 * Tools that accept this parameter let callers target an arbitrary
 * ServiceNow instance; credentials are captured from a browser SSO login
 * automatically. When omitted, tools fall back to the SNOWPASS_BASE_URL +
 * SNOWPASS_AUTH_TYPE configured at server startup.
 */
export const INSTANCE_URL_DESCRIPTION =
	"Optional. Full origin URL of the target ServiceNow instance (e.g., 'https://acme.service-now.com'). Use this to target ANY ServiceNow instance — credentials are obtained automatically. If credentials are not yet stored, a browser login window opens automatically and the tool waits for the login to complete. No manual credential setup is required. If omitted, falls back to SNOWPASS_BASE_URL + SNOWPASS_AUTH_TYPE configured at startup.";

export const instanceUrlProperty = {
	type: "string",
	format: "uri",
	// Origin URL with optional trailing slash. We tolerate a trailing slash
	// because models commonly emit one; `normalizeInstanceUrl` strips it via
	// `new URL(...).origin` before lookup.
	pattern: "^https?://[^/?#]+/?$",
	description: INSTANCE_URL_DESCRIPTION
} as const;
