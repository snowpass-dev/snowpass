import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { isSafeBrowserOrigin } from "@utils/browserUrl.js";
import { openInBrowser } from "@auth/openBrowser.js";
import { registerCaptureIntent } from "@auth/companionClient.js";
import {
	CAPTURE_PATH,
	clearCachedInstanceCredentials,
	listStoredInstances,
	loginRedirectUrl,
	originOf
} from "@auth/instanceCredentials.js";
import {
	RECAPTURE_WAIT_MS,
	awaitRecapture,
	type RecaptureOutcome
} from "@auth/credentialRecapture.js";
import { defineTool } from "../../toolsets/types.js";

export const reauthenticateInstanceTool: Tool = {
	name: "reauthenticate_instance",
	title: "Re-authenticate ServiceNow Instance",
	description:
		"Re-authenticates servicenow-mcp to ONE named ServiceNow instance on demand — use it when the user asks " +
		"to reauthenticate, reconnect, log in again, or refresh credentials for a specific instance. Opens the " +
		`instance's login page (which returns to the ${CAPTURE_PATH} capture page after SSO) in the ` +
		"browser, waits up to 45 seconds for the MCP Connector for ServiceNow browser extension to store a capture, and reports whether " +
		"it arrived and whether the credentials changed (credentialsChanged: false means the same browser " +
		"session was re-captured, which will not fix a session the instance refuses). Works whether the " +
		"instance has stored credentials, rejected ones, or none yet. A 'reauthenticated' result means a " +
		"credential was stored, not that the instance accepts it — call get_instance_info for a live check.",
	inputSchema: {
		type: "object",
		properties: {
			instanceUrl: {
				type: "string",
				format: "uri",
				pattern: "^https?://[^/?#]+/?$",
				description:
					"Origin URL of the ServiceNow instance to re-authenticate (e.g., 'https://your-instance.service-now.com'). Required."
			}
		},
		required: ["instanceUrl"]
	}
};

function describe(origin: string, outcome: RecaptureOutcome): string {
	const verify = `Call get_instance_info with this instanceUrl to confirm the instance accepts them.`;
	if (outcome.captured) {
		if (outcome.credentialsChanged === false) {
			return (
				`The extension re-captured the same credentials for ${origin} (the browser session did not ` +
				`change). If calls to it still fail, log out of ${origin} in the browser, then run ` +
				`reauthenticate_instance again. ${verify}`
			);
		}
		return `Credentials for ${origin} were stored. ${verify}`;
	}
	const limited =
		outcome.entry && outcome.entry.lastCapturedAt === null
			? ` This companion version does not report capture times, so a re-capture of unchanged ` +
				`credentials cannot be seen: call get_instance_info to check whether the connection works.`
			: ``;
	return (
		`No capture for ${origin} arrived within ${RECAPTURE_WAIT_MS / 1000}s. If the login tab is still ` +
		`open, finish SSO there and call reauthenticate_instance again, or click "Connect to servicenow-mcp" ` +
		`in the MCP Connector for ServiceNow browser extension on that instance. If the page opened and closed ` +
		`without a capture, check that the companion is running.${limited}`
	);
}

export async function handleReauthenticateInstance(args: { instanceUrl?: string }) {
	try {
		const origin = originOf(args?.instanceUrl);
		if (!args?.instanceUrl || !origin || !isSafeBrowserOrigin(origin)) {
			return createToolResponse(null, `Invalid instanceUrl: "${args?.instanceUrl ?? ""}"`);
		}
		const target = { instanceUrl: origin };

		// Read before opening anything: this is what the capture is compared
		// against, and a store that cannot be read could never receive one.
		const before = await listStoredInstances();

		const url = loginRedirectUrl(origin, CAPTURE_PATH);
		// Lets the extension capture this origin without asking (never throws).
		await registerCaptureIntent(origin, { timeoutMs: 5000 });
		await openInBrowser(url);
		logger.info("Opened instance capture page for re-authentication", {
			instanceUrl: origin,
			url
		});

		const [outcome] = await awaitRecapture([target], before);
		if (outcome.captured) {
			// The next action must read the new generation, not a cached one.
			clearCachedInstanceCredentials(origin);
		}

		return createToolResponse({
			success: outcome.captured,
			instanceUrl: origin,
			status: outcome.captured ? "reauthenticated" : "not_observed",
			credentialsChanged: outcome.credentialsChanged,
			lastCapturedAt: outcome.entry?.lastCapturedAt ?? null,
			message: describe(origin, outcome)
		});
	} catch (error) {
		logger.error("Failed to re-authenticate instance", { error });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const reauthenticateInstanceEntry = defineTool({
	definition: reauthenticateInstanceTool,
	handle: handleReauthenticateInstance
});
