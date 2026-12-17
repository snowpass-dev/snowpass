/**
 * Shared input-schema fragment for the optional `instanceUrl` parameter.
 *
 * Tools that accept this parameter let callers target an arbitrary
 * ServiceNow instance whose credentials live in the companion's credential
 * store (captured by the MCP Connector for ServiceNow browser extension). When omitted, tools fall back to the SNC_BASE_URL + SNC_AUTH_TYPE
 * configured at server startup.
 */
export const INSTANCE_URL_DESCRIPTION =
	"Optional. Full origin URL of the target ServiceNow instance (e.g., 'https://your-instance.service-now.com'). Use this to target ANY ServiceNow instance — credentials are obtained automatically. If credentials are not yet stored, a browser tab will open for authentication and the tool will wait (up to 3 minutes) for login to complete. No manual credential setup is required. If omitted, uses the default instance (SNC_BASE_URL) configured at startup; if no default instance is configured, the call fails and asks for instanceUrl.";

export const instanceUrlProperty = {
	type: "string",
	format: "uri",
	// Origin URL with optional trailing slash. We tolerate a trailing slash
	// because models commonly emit one; `normalizeInstanceUrl` strips it via
	// `new URL(...).origin` before lookup.
	pattern: "^https?://[^/?#]+/?$",
	description: INSTANCE_URL_DESCRIPTION
} as const;
