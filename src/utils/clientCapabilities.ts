/**
 * Client capabilities utility functions
 * Used to check MCP client capabilities like sampling support
 */
import type { ClientCapabilities } from "@modelcontextprotocol/server";

/**
 * Check if the calling client supports MCP sampling
 * @param capabilities - The session's client capabilities
 * @returns true if the client supports sampling, false otherwise
 */
export function clientSupportsSampling(
	capabilities: ClientCapabilities | undefined | null
): boolean {
	return capabilities?.sampling !== undefined && capabilities.sampling !== null;
}

/**
 * Check if sampling is available and throw descriptive error if not
 * @param capabilities - The session's client capabilities
 * @throws Error if the client doesn't support sampling
 */
export function requireSampling(capabilities: ClientCapabilities | undefined | null): void {
	if (!clientSupportsSampling(capabilities)) {
		throw new Error(
			"This tool requires MCP sampling, which is not supported by the current client. " +
				"Please use a client that supports sampling (e.g., Claude Desktop, Cursor)."
		);
	}
}
