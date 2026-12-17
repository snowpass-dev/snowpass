/**
 * Values shared with the servicenow-mcp companion. The ones marked "contract"
 * must match src/companion/constants.ts; test/constants.test.js asserts them.
 */

/** Contract: port the companion listens on unless the pair code says otherwise. */
export const DEFAULT_COMPANION_PORT = 47600;

/** Contract: the instance page whose visit asks the extension to capture. */
export const CAPTURE_PATH = "/snmcp_capture";

/** Contract: companion HTTP API version this extension speaks. */
export const CONTRACT_VERSION = 3;

/** Contract: credential document schema version returned by credential routes. */
export const SCHEMA_VERSION = 3;

/** Contract: token prefixes. */
export const MCP_TOKEN_PREFIX = "snmcp_mcp_";
export const EXT_TOKEN_PREFIX = "snmcp_ext_";

/** Contract: `service` field of GET /health. */
export const SERVICE_NAME = "servicenow-mcp-companion";

/** The only host the extension ever sends companion requests to. */
export const COMPANION_HOST = "127.0.0.1";

/** Every companion request is aborted after this long. */
export const COMPANION_TIMEOUT_MS = 5000;

/**
 * A pending capture marker older than this is ignored and cleared. Any event
 * on the pending tab refreshes it, so slow MFA does not run it out.
 */
export const PENDING_TTL_MS = 15 * 60 * 1000;

/**
 * However often it is refreshed, a pending marker ends this long after it was
 * created, and its tab is closed after a capture only within PENDING_TTL_MS
 * of creation (re-review L7).
 */
export const PENDING_MAX_AGE_MS = 30 * 60 * 1000;

/** A capture the user asked for in the popup (Connect, Refresh, Add) lasts this long. */
export const LOCAL_INTENT_TTL_MS = 10 * 60 * 1000;

/** A popup action queued while Chrome's site-access prompt is open lasts this long. */
export const QUEUED_ACTION_TTL_MS = 10 * 60 * 1000;

/** Page probe fetches (navpage.do, current_user) are aborted after this long. */
export const PROBE_FETCH_TIMEOUT_MS = 10000;

/** Page probe attempts while waiting for the session token to appear. */
export const CAPTURE_ATTEMPTS = 5;
export const CAPTURE_RETRY_DELAY_MS = 500;

/** Instance hosts covered by the required host permission. */
export const BUILT_IN_HOST_SUFFIX = ".service-now.com";

/** Command shown when the companion cannot be reached. */
export const COMPANION_START_COMMAND = "npx -y @py-element/servicenow-mcp@latest companion start";

/** Command that prints a pair code. */
export const COMPANION_PAIR_COMMAND = "npx -y @py-element/servicenow-mcp@latest companion pair";
