import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse, handleServiceNowError } from "@utils/toolHelpers.js";
import { originOf, peekStoredInstanceStatus, type PeekOptions } from "@auth/instanceCredentials.js";
import { fetchInstanceProperties } from "@services/instance/index.js";
import {
	canContactInstance,
	classifyCredentialStatus,
	credentialRecoveryHint,
	type CredentialPreflight
} from "./credentialPreflight.js";
import { parseUpgradeState, upgradeStateNote } from "./upgradeState.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for a cheap "what is this instance?" in one round-trip.
 */
export const getInstanceInfoTool: Tool = {
	name: "get_instance_info",
	title: "Get Instance Info",
	description:
		"Live connection check plus instance identity in ONE round-trip — the tool to use when asked whether " +
		"servicenow-mcp is still connected to an instance (list_instances only shows stored history). Real " +
		"values mean the stored credential works right now, and the call updates the verification evidence " +
		"list_instances shows. A single batched sys_properties query returns " +
		"instanceName, instanceId, buildDate, buildTag, instanceType, schedulers, instanceDomain and " +
		"helpVersion, plus upgradeState and upgradeStateNote — so 'can I reach this instance?' and " +
		"'what is it?' are one call. Values are reported exactly as the instance stores them; nothing is " +
		"parsed or inferred, so buildTag is the raw tag and helpVersion is the embedded-help content " +
		"version (it sometimes matches the build tag's family token and sometimes does not — the " +
		"caller decides what it means). upgradeState is 'in-sync' | 'mismatch' | 'partial' | " +
		"'unknown', derived by comparing glide.war against glide.war.assigned: 'mismatch' means an " +
		"upgrade is in flight or was rolled back, and those two cannot be told apart from these " +
		"properties alone. Output order: instanceName → instanceId → buildDate → buildTag → " +
		"instanceType → schedulers → instanceDomain → helpVersion → upgradeState → upgradeStateNote. " +
		"PEEK-ONLY when the credential store holds no usable credentials: every field is null and a " +
		"`hint` explains which state applies, instead of opening a browser (no 60-second wait) — the " +
		"`hint` is also what distinguishes 'never contacted the instance' from 'read it, properties " +
		"genuinely absent'. When the hint says credentials are missing or rejected, reauthenticate_instance " +
		"re-authenticates. Credential state itself is not reported here; use list_instances. " +
		"Requires instanceUrl — this tool always targets one named instance.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				// Origin URL with optional trailing slash, same tolerance as the shared fragment.
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Origin URL of the ServiceNow instance to report on (e.g., 'https://your-instance.service-now.com'). " +
					"Required — this tool always targets one named instance."
			}
		},
		required: ["instanceUrl"]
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
 * Handle the get_instance_info tool.
 *
 * Always peek-only up front: one schema-v3 bulk metadata read (filtered to the
 * requested origin in memory) answers whether the instance can be contacted
 * BEFORE any request goes out, so an instance with no usable credentials gets
 * an immediate hint — the browser-auth flow (up to 60s) is never opened and
 * the instance is never contacted. An unreadable local store is an explicit
 * error, not fabricated status.
 *
 * Response fields always appear in the specified order —
 * instanceName → instanceId → buildDate → buildTag → instanceType →
 * schedulers → instanceDomain → helpVersion → upgradeState → upgradeStateNote —
 * with nulls (plus a `hint`) when the store holds no usable credentials.
 * No source flag, no server time, no credential status.
 */
export async function handleGetInstanceInfo(args?: { instanceUrl?: string }) {
	const origin = originOf(args?.instanceUrl);
	if (origin === null) {
		return createToolResponse(null, `Invalid instanceUrl: "${args?.instanceUrl}"`);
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
			instanceName: null,
			instanceId: null,
			buildDate: null,
			buildTag: null,
			instanceType: null,
			schedulers: null,
			instanceDomain: null,
			helpVersion: null,
			upgradeState: null,
			upgradeStateNote: null,
			hint: credentialRecoveryHint(origin, preflight)
		});
	}

	try {
		const properties = await fetchInstanceProperties(origin);
		const upgradeState = parseUpgradeState(properties.war, properties.warAssigned);
		return createToolResponse({
			instanceName: properties.instanceName,
			instanceId: properties.instanceId,
			buildDate: properties.buildDate,
			buildTag: properties.buildTag,
			instanceType: properties.instanceType,
			schedulers: properties.schedulers,
			instanceDomain: properties.instanceDomain,
			helpVersion: properties.helpVersion,
			upgradeState,
			upgradeStateNote: upgradeStateNote(upgradeState)
		});
	} catch (error) {
		logger.error("Failed to get instance info", { instanceUrl: origin, error });
		return handleServiceNowError(error, "instance info", origin);
	}
}

export const getInstanceInfoEntry = defineTool({
	definition: getInstanceInfoTool,
	handle: handleGetInstanceInfo
});
