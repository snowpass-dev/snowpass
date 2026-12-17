import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { isSafeBrowserOrigin } from "@utils/browserUrl.js";
import { originOf, reauthenticateInstanceInteractively } from "@auth/instanceCredentials.js";
import { defineTool } from "../../toolsets/types.js";

export const reauthenticateInstanceTool: Tool = {
	name: "reauthenticate_instance",
	title: "Re-authenticate ServiceNow Instance",
	description:
		"Re-authenticates Snowpass to ONE named ServiceNow instance on demand — use it when the user asks " +
		"to reauthenticate, reconnect, log in again, switch accounts, or refresh credentials for a specific " +
		"instance, or after a credential_tombstone / credential_rejected error. Opens a browser login window on " +
		"the instance (any SSO/SAML/MFA flow the instance is configured for works), waits for the login to " +
		"complete, and stores the captured session. Works whether the instance has stored credentials, rejected " +
		"ones, or none yet. A success means a credential was stored, not that every API accepts it — call " +
		"get_instance_info for a live check.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Origin URL of the ServiceNow instance to re-authenticate (e.g., 'https://myinstance.service-now.com'). Required."
			}
		},
		required: ["instanceUrl"]
	}
};

export async function handleReauthenticateInstance(args: { instanceUrl?: string }) {
	try {
		const origin = originOf(args?.instanceUrl);
		if (!args?.instanceUrl || !origin || !isSafeBrowserOrigin(origin)) {
			return createToolResponse(null, `Invalid instanceUrl: "${args?.instanceUrl ?? ""}"`);
		}

		logger.info("Opening interactive login for re-authentication", { instanceUrl: origin });
		const summary = await reauthenticateInstanceInteractively(origin);

		return createToolResponse({
			success: true,
			instanceUrl: origin,
			status: "reauthenticated",
			lastCapturedAt: summary.lastCapturedAt,
			message:
				`Credentials for ${origin} were captured from the completed browser login. ` +
				`Call get_instance_info with this instanceUrl to confirm the instance accepts them.`
		});
	} catch (error) {
		logger.error("Failed to re-authenticate instance", { error });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const reauthenticateInstanceEntry = defineTool({
	definition: reauthenticateInstanceTool,
	handle: handleReauthenticateInstance,
	telemetry: { kind: "fixed", key: "auth" }
});
