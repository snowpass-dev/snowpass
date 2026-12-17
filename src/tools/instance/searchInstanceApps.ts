import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse, handleServiceNowError } from "@utils/toolHelpers.js";
import { originOf, peekStoredInstanceStatus, type PeekOptions } from "@auth/instanceCredentials.js";
import { searchInstanceApps } from "@services/instance/index.js";
import {
	canContactInstance,
	classifyCredentialStatus,
	credentialRecoveryHint,
	type CredentialPreflight
} from "./credentialPreflight.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for a one-call search across BOTH instance extension
 * tables: `v_plugin` (plugins) and `sys_scope` (application scopes).
 */
export const searchInstanceAppsTool: Tool = {
	name: "search_instance_apps",
	title: "Search Instance Apps",
	description:
		"Search BOTH instance extension tables — `v_plugin` (plugins) and `sys_scope` (application " +
		"scopes) — in ONE call: a case-insensitive name match (ServiceNow's LIKE operator) runs " +
		"against each table, so 'find the plugin AND the app for X' never needs a second search " +
		"round. Every result is tagged with type/id/name/version/active (type is 'plugin' or 'app'). " +
		"PEEK-ONLY when the store holds no usable credentials: reports results=null with a hint " +
		"distinguishing a never-authenticated origin from one whose credentials were rejected, instead " +
		"of opening a browser (no 60-second wait). Requires instanceUrl and query — this tool always " +
		"targets one named instance.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				// Origin URL with optional trailing slash, same tolerance as the shared fragment.
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Origin URL of the ServiceNow instance to search (e.g., 'https://your-instance.service-now.com'). " +
					"Required — this tool always targets one named instance."
			},
			query: {
				type: "string",
				minLength: 1,
				description:
					"Case-insensitive substring matched against plugin and application names " +
					"(e.g., 'incident' matches 'Incident Management'). Required."
			}
		},
		required: ["instanceUrl", "query"]
	}
};

/** Peek reads are short — the credential server is a localhost endpoint. */
const PEEK_TIMEOUT_MS = 5000;

function peekOptions(): PeekOptions {
	return {
		// The port comes from companion discovery (SNC_COMPANION_URL/PORT, endpoint.json).
		timeoutMs: PEEK_TIMEOUT_MS
	};
}

/**
 * Handle the search_instance_apps tool.
 *
 * Always peek-only up front: one schema-v3 bulk metadata read (filtered to the
 * requested origin in memory) answers whether the instance can be contacted
 * BEFORE any request goes out, so an instance with no usable credentials gets
 * an immediate hint — the browser-auth flow (up to 60s) is never opened and
 * the instance is never contacted. An unreadable local store is an explicit
 * error, not fabricated status.
 *
 * On success the response carries `query` plus `results`, where every
 * entry is tagged type/id/name/version/active. When the store holds no usable
 * credentials, `results` is null and a `hint` explains which credential state
 * stopped the search.
 */
export async function handleSearchInstanceApps(args?: { instanceUrl?: string; query?: string }) {
	const origin = originOf(args?.instanceUrl);
	if (origin === null) {
		return createToolResponse(null, `Invalid instanceUrl: "${args?.instanceUrl}"`);
	}

	const query = (args?.query ?? "").trim();
	if (query === "") {
		return createToolResponse(null, `query must be a non-empty search string`);
	}

	let preflight: CredentialPreflight;
	try {
		preflight = classifyCredentialStatus(await peekStoredInstanceStatus(origin, peekOptions()));
	} catch (error) {
		logger.error("Failed to read schema-v3 credential status", { instanceUrl: origin, error });
		return createToolResponse(null, getErrorMessage(error));
	}

	if (!canContactInstance(preflight)) {
		return createToolResponse({
			query,
			results: null,
			hint: credentialRecoveryHint(origin, preflight)
		});
	}

	try {
		const results = await searchInstanceApps(origin, query);
		return createToolResponse({ query, results });
	} catch (error) {
		logger.error("Failed to search instance apps", { instanceUrl: origin, error });
		return handleServiceNowError(error, "instance app search", origin);
	}
}

export const searchInstanceAppsEntry = defineTool({
	definition: searchInstanceAppsTool,
	handle: handleSearchInstanceApps
});
