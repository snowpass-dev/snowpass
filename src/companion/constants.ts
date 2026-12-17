/**
 * Values shared by the companion, the MCP client and the browser extension.
 *
 * The contract values here must match extension/lib/constants.js; the
 * extension's test/constants.test.js imports this file and asserts equality.
 * Keep this module free of dependencies other than the capture path, so the
 * extension test can load it without the server's path aliases.
 */
export { CAPTURE_PATH } from "../auth/capturePath.js";

/** Contract: port the companion listens on unless told otherwise. */
export const DEFAULT_COMPANION_PORT = 47600;

/** Contract: companion HTTP API version (GET /health contractVersion). */
export const CONTRACT_VERSION = 3;

/** Contract: credential document schema version returned by credential routes. */
export const SCHEMA_VERSION = 3;

/** Contract: bearer token prefixes. */
export const MCP_TOKEN_PREFIX = "snmcp_mcp_";
export const EXT_TOKEN_PREFIX = "snmcp_ext_";

/** Contract: `service` field of GET /health. */
export const SERVICE_NAME = "servicenow-mcp-companion";

/** Directory name of the companion home under the per-OS data directory. */
export const APP_DIR_NAME = "servicenow-mcp";

/** OS keychain service name; accounts are `store-key-<keyId>`. */
export const KEYCHAIN_SERVICE = "servicenow-mcp";

/** npm package that provides the `servicenow-mcp` bin. */
export const NPM_PACKAGE = "@py-element/servicenow-mcp";

/** launchd label / systemd unit / scheduled task name for `companion install`. */
export const LAUNCHD_LABEL = "io.github.yadav-prakhar.servicenow-mcp.companion";
export const SYSTEMD_UNIT_NAME = "servicenow-mcp-companion.service";
export const WINDOWS_TASK_NAME = "servicenow-mcp-companion";

/** Request bodies above this many bytes are refused with 413. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Pairing: code lifetime, wrong proofs before further wrong proofs are rate limited (the code itself is never burned), paired extensions. */
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const PAIRING_MAX_ATTEMPTS = 5;
export const MAX_PAIRINGS = 5;

/** How the running companion was started (GET /health managedBy). */
export type ManagedBy = "spawn" | "service" | "manual";
export const MANAGED_BY_VALUES: readonly ManagedBy[] = ["spawn", "service", "manual"];
