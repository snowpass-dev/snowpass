import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import {
	CAPTURE_PATH,
	CredentialStoreUnavailableError,
	listStoredInstances,
	originOf,
	type CredentialVerification,
	type PeekOptions
} from "@auth/instanceCredentials.js";
import { defineTool } from "../../toolsets/types.js";

export const listInstancesTool: Tool = {
	name: "list_instances",
	title: "List ServiceNow Instances",
	description:
		"List the ServiceNow connections servicenow-mcp has stored in the companion's local credential store. " +
		`\`instances\` holds every stored origin (captured with the "Connect this tab" button of the browser extension, the instance's ${CAPTURE_PATH} page, or reauthenticate_instance); recovery-needed entries come first. ` +
		"Each item has instanceUrl, credentialPresent (false after the instance rejected the credential), lastVerification " +
		"(the last acceptance (2xx) or rejection (401) servicenow-mcp recorded for this credential; other failures are not recorded, and null means none has been recorded since it was captured) " +
		"lastCapturedAt (when the companion last stored it; null when the companion does not report it) " +
		"and userName (the ServiceNow user the extension saw when it captured; null when unknown). " +
		"An empty store, or a companion that is not running, comes back with a `hint` saying what to do next " +
		"(pair the extension with pair_browser_extension, or start the companion). " +
		"This is stored history, NOT a live check: to confirm a connection works right now, call get_instance_info " +
		"— a successful call updates lastVerification. " +
		"To re-authenticate, use reauthenticate_instance. " +
		"Optional instanceUrl filters the same single bulk result to one stored origin. " +
		"PEEK-ONLY: makes one localhost metadata request — never opens a browser and never contacts a ServiceNow instance.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Optional. Origin URL of one stored instance (e.g., 'https://your-instance.service-now.com'). " +
					"Omit to list every origin in the store."
			}
		},
		required: []
	}
};

/** Exact public status shape returned for every stored origin. */
export interface InstanceStatusReport {
	instanceUrl: string;
	credentialPresent: boolean;
	lastVerification: CredentialVerification | null;
	lastCapturedAt: string | null;
	userName: string | null;
}

/** Next steps when the store is empty (shown as `hint`). */
export const EMPTY_STORE_HINT =
	"No instances are stored yet. Pair the MCP Connector for ServiceNow browser extension with the companion " +
	"(call pair_browser_extension, or run `servicenow-mcp companion pair`), then log in to an instance in that " +
	'browser and use the extension\'s "Connect this tab" — or call any instance tool with its instanceUrl to open the login page.';

/** Next steps when the companion cannot be reached. */
export const COMPANION_DOWN_HINT =
	"The companion (the local credential store the extension writes to) is not reachable. Start it with " +
	"`servicenow-mcp companion start` (servicenow-mcp also starts it automatically unless " +
	'SNC_COMPANION_AUTOSTART=false), then pair the extension if its popup does not show "Paired".';

/** Peek reads are short — the credential server is a localhost endpoint. */
const PEEK_TIMEOUT_MS = 5000;

function peekOptions(): PeekOptions {
	return {
		// The port comes from companion discovery (SNC_COMPANION_URL/PORT, endpoint.json).
		timeoutMs: PEEK_TIMEOUT_MS
	};
}

function recoveryRank(report: InstanceStatusReport): 0 | 1 | 2 {
	if (!report.credentialPresent) return 0;
	return report.lastVerification ? 2 : 1;
}

/**
 * Deterministic display order: credential-less/rejected entries first, then
 * present-unverified, then present-verified. Newest observation wins inside
 * each group; `instanceUrl` is the stable final tie-break. Pure.
 */
export function sortInstanceStatuses(reports: InstanceStatusReport[]): InstanceStatusReport[] {
	return [...reports].sort((a, b) => {
		const rankDifference = recoveryRank(a) - recoveryRank(b);
		if (rankDifference !== 0) return rankDifference;

		const observedA = a.lastVerification?.observedAt ?? null;
		const observedB = b.lastVerification?.observedAt ?? null;
		if (observedA !== observedB) {
			if (observedA === null) return 1;
			if (observedB === null) return -1;
			return observedA < observedB ? 1 : -1;
		}
		return a.instanceUrl.localeCompare(b.instanceUrl);
	});
}

/**
 * Enumerate the store once and optionally filter it in memory.
 *
 * The optional origin filter never causes a per-instance request. Only entries
 * already present in the local store are reported.
 */
export async function handleListInstances(args: { instanceUrl?: string }) {
	try {
		const requestedOrigin = args?.instanceUrl ? originOf(args.instanceUrl) : null;
		if (args?.instanceUrl && requestedOrigin === null) {
			return createToolResponse(null, `Invalid instanceUrl: "${args.instanceUrl}"`);
		}

		const stored = await listStoredInstances(peekOptions());
		const matches = (entry: { instanceUrl: string }) =>
			!requestedOrigin || entry.instanceUrl === requestedOrigin;

		const instances = sortInstanceStatuses(stored.filter(matches));
		return createToolResponse({
			instances,
			...(stored.length === 0 ? { hint: EMPTY_STORE_HINT } : {})
		});
	} catch (error) {
		logger.error("Failed to list ServiceNow instances", { error });
		const message = getErrorMessage(error);
		return createToolResponse(
			null,
			error instanceof CredentialStoreUnavailableError
				? `${message}\n\nHint: ${COMPANION_DOWN_HINT}`
				: message
		);
	}
}

export const listInstancesEntry = defineTool({
	definition: listInstancesTool,
	handle: handleListInstances
});
