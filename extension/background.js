/**
 * Service worker. Listeners are registered synchronously at top level so
 * Chrome can wake the worker for them; all logic lives in lib/.
 */

import {
	cancelQueuedAction,
	createCapturer,
	handlePermissionsAdded,
	handleTabUpdate,
	refreshBadge,
	runQueuedAction,
	validateAction
} from "./lib/capture.js";
import { createCompanionClient } from "./lib/companion.js";
import {
	clearCaptureStatus,
	clearPending,
	getPairing,
	movePending,
	queueAction,
	removeConnectRequest,
	removeNeedsGrant
} from "./lib/storage.js";
import { instanceOrigin } from "./lib/pageClassifier.js";

const companion = createCompanionClient({ getPairing });
const capturer = createCapturer({ companion });

function report(error) {
	// Only the error name and code; never request bodies, tokens or cookies.
	console.warn("MCP Connector:", error && (error.code || error.name || "error"));
}

// Only status and URL changes matter: handleTabUpdate returns at once for
// title and favicon updates. (Chrome's tabs.onUpdated takes no event filter;
// passing one throws and would stop this worker from registering anything.)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
	handleTabUpdate(capturer, tabId, changeInfo, tab).catch(report);
});

chrome.tabs.onRemoved.addListener((tabId) => {
	clearPending(tabId).catch(report);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
	movePending(removedTabId, addedTabId).catch(report);
});

chrome.permissions.onAdded.addListener(() => {
	handlePermissionsAdded(capturer).catch(report);
});

chrome.runtime.onInstalled.addListener(() => {
	refreshBadge().catch(report);
});

chrome.runtime.onStartup.addListener(() => {
	refreshBadge().catch(report);
});

const isId = (value) => typeof value === "string" && /^[\w-]{8,64}$/.test(value);

async function dismiss(kind, origin) {
	if (instanceOrigin(origin) !== origin) return { ok: false, reason: "bad_request" };
	if (kind === "status") await clearCaptureStatus(origin);
	else if (kind === "connect") await removeConnectRequest(origin);
	else if (kind === "grant") await removeNeedsGrant([origin]);
	else return { ok: false, reason: "bad_request" };
	await refreshBadge();
	return { ok: true };
}

/**
 * True for this extension's own pages (the popup, also when opened in a tab).
 * There are no content scripts; anything else is refused.
 */
export function isOwnPage(sender) {
	if (!sender || sender.id !== chrome.runtime.id) return false;
	const own = `chrome-extension://${chrome.runtime.id}`;
	if (typeof sender.origin === "string") return sender.origin === own;
	return typeof sender.url === "string" && sender.url.startsWith(`${own}/`);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	if (!isOwnPage(sender) || !message || typeof message !== "object") return false;
	let work;
	switch (message.type) {
		case "queueAction": {
			// Stored before the popup asks for site access, so the action survives
			// the popup closing while Chrome's prompt is open.
			const action = validateAction(message.action);
			work =
				action && isId(message.id)
					? queueAction(message.id, action).then(() => ({ ok: true }))
					: Promise.resolve({ ok: false, reason: "bad_request" });
			break;
		}
		case "runQueued":
			work = isId(message.id)
				? runQueuedAction(capturer, message.id)
				: Promise.resolve({ ok: false, reason: "bad_request" });
			break;
		case "cancelQueued":
			work = isId(message.id)
				? cancelQueuedAction(message.id)
				: Promise.resolve({ ok: false, reason: "bad_request" });
			break;
		case "dismiss":
			work = dismiss(message.kind, message.origin);
			break;
		case "refreshBadge":
			work = refreshBadge().then(() => ({ ok: true }));
			break;
		default:
			return false;
	}
	work.then((result) => sendResponse(result)).catch((error) => {
		report(error);
		sendResponse({ ok: false, reason: "internal_error" });
	});
	return true;
});
