import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import {
	listStoredInstances,
	originOf,
	type CredentialVerification
} from "@auth/instanceCredentials.js";
import { defineTool } from "../../toolsets/types.js";

export const listInstancesTool: Tool = {
	name: "list_instances",
	title: "List ServiceNow Instances",
	description:
		"List the ServiceNow connections Snowpass has in its local credential store. " +
		"Each item has instanceUrl, credentialPresent (false after the instance rejected the credential " +
		"or before the first capture since the server started), lastVerification " +
		"(the last acceptance (2xx) or rejection (401) Snowpass recorded for this credential; other failures " +
		"are not recorded, and null means none has been recorded since it was captured) " +
		"and lastCapturedAt (when the browser login last captured it). Recovery-needed entries come first. " +
		"This is stored history, NOT a live check: to confirm a connection works right now, call get_instance_info " +
		"— a successful call updates lastVerification. To re-authenticate, use reauthenticate_instance. " +
		"Optional instanceUrl filters the list to one stored origin. " +
		"PEEK-ONLY: reads local metadata — never opens a browser and never contacts a ServiceNow instance.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Optional. Origin URL of one stored instance (e.g., 'https://myinstance.service-now.com'). " +
					"Omit to list every known origin."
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

		const observedA = a.lastVerification?.at ?? null;
		const observedB = b.lastVerification?.at ?? null;
		if (observedA !== observedB) {
			if (observedA === null) return 1;
			if (observedB === null) return -1;
			return observedA < observedB ? 1 : -1;
		}
		return a.instanceUrl.localeCompare(b.instanceUrl);
	});
}

/**
 * Enumerate the local store once and optionally filter it in memory. Only
 * entries already present in the store are reported.
 */
export async function handleListInstances(args: { instanceUrl?: string }) {
	try {
		const requestedOrigin = args?.instanceUrl ? originOf(args.instanceUrl) : null;
		if (args?.instanceUrl && requestedOrigin === null) {
			return createToolResponse(null, `Invalid instanceUrl: "${args.instanceUrl}"`);
		}

		const stored = await listStoredInstances();
		const matches = (entry: { instanceUrl: string }) =>
			!requestedOrigin || entry.instanceUrl === requestedOrigin;

		return createToolResponse({
			instances: sortInstanceStatuses(stored.filter(matches))
		});
	} catch (error) {
		logger.error("Failed to list ServiceNow instances", { error });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const listInstancesEntry = defineTool({
	definition: listInstancesTool,
	handle: handleListInstances,
	telemetry: { kind: "fixed", key: "instance" }
});
