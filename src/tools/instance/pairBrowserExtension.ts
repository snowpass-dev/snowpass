import { Tool } from "@modelcontextprotocol/server";
import { logger } from "@utils/index.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { ensureCompanionRunning } from "@auth/companionTransport.js";
import { startPairing } from "@auth/companionClient.js";
import { defineTool } from "../../toolsets/types.js";

export const pairBrowserExtensionTool: Tool = {
	name: "pair_browser_extension",
	title: "Pair Browser Extension",
	description:
		"Start pairing the MCP Connector for ServiceNow browser extension with the local companion (the encrypted " +
		"credential store the extension writes captured sessions to), starting the companion if needed. Returns a " +
		"one-time code such as 47600-K7QF-M2XD-9WTA, valid for 5 minutes: show it to the user and ask them to open the " +
		"extension popup, enter it and press Pair. A new call replaces any earlier code. Pairing is needed once per " +
		'browser profile; when the popup already shows "Paired" this is not needed. This tool does not wait for the ' +
		"user: call list_instances afterwards to see captured instances. Never contacts a ServiceNow instance.",
	inputSchema: {
		type: "object",
		properties: {
			label: {
				type: "string",
				minLength: 1,
				maxLength: 64,
				description:
					"Optional name for this pairing (e.g. 'Work Chrome'), shown by `servicenow-mcp companion status`."
			}
		},
		required: []
	}
};

export async function handlePairBrowserExtension(args: { label?: string } = {}) {
	try {
		const ensured = await ensureCompanionRunning({ forceStart: true });
		if (ensured.state !== "running") {
			return createToolResponse(
				null,
				`The companion is not running and could not be started (${ensured.reason}). ` +
					"Start it with `servicenow-mcp companion start`, then call pair_browser_extension again."
			);
		}
		const pairing = await startPairing(args?.label ?? null);
		return createToolResponse({
			code: pairing.code,
			expiresAt: pairing.expiresAt,
			instructions:
				`Open the "MCP Connector for ServiceNow" extension popup in the browser you use for ServiceNow, enter ` +
				`${pairing.code} and press Pair. The code works once and expires at ${pairing.expiresAt}. After pairing, ` +
				'log in to an instance in that browser and press "Connect this tab" in the popup (or call any instance ' +
				"tool with its instanceUrl to open the login page)."
		});
	} catch (error) {
		logger.error("Failed to start browser extension pairing", {
			error: getErrorMessage(error)
		});
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const pairBrowserExtensionEntry = defineTool({
	definition: pairBrowserExtensionTool,
	handle: handlePairBrowserExtension
});
