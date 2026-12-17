import { CompanionError, createCompanionClient, parsePairingCode } from "../lib/companion.js";
import {
	COMPANION_PAIR_COMMAND,
	COMPANION_START_COMMAND,
	DEFAULT_COMPANION_PORT
} from "../lib/constants.js";
import { describeError, describeReason } from "../lib/messages.js";
import { instanceOrigin, isSsoHopPage, parseInstanceInput } from "../lib/pageClassifier.js";
import {
	hasOriginAccess,
	isBuiltInOrigin,
	requestOriginAccess,
	revokeOriginAccess
} from "../lib/permissions.js";
import {
	clearPairing,
	getCaptureStatus,
	getConnectRequests,
	getNeedsGrant,
	getPairing,
	setPairing
} from "../lib/storage.js";

const companion = createCompanionClient({ getPairing });
const $ = (id) => document.getElementById(id);

/** Origin and id of the active tab, read on open so click handlers stay synchronous. */
let activeTab = { id: null, origin: null, url: null, incognito: false };
let startingRetried = false;

/** Message the service worker; a dead or missing worker becomes a failed result, not a throw. */
async function send(message) {
	try {
		const result = await chrome.runtime.sendMessage(message);
		return result ?? { ok: false, reason: "internal_error" };
	} catch (_) {
		return { ok: false, reason: "internal_error" };
	}
}

function say(text) {
	$("message").textContent = text || "";
}

function setState(text, tone = "") {
	const pill = $("state");
	pill.textContent = text;
	pill.className = `pill ${tone}`.trim();
}

function show(...sectionIds) {
	for (const id of ["unreachable", "pair", "paired"]) $(id).hidden = !sectionIds.includes(id);
	// Hidden only on the plain "not paired" screen; a broken or untrusted
	// companion must still let the user drop the pairing here.
	$("unpair").hidden = sectionIds.includes("pair") && !sectionIds.includes("repair");
}

/** Disable `button` while `work` runs, so a double click cannot start it twice. */
async function busy(button, work) {
	if (button.disabled) return undefined;
	button.disabled = true;
	try {
		return await work();
	} finally {
		button.disabled = false;
	}
}

export function relativeTime(iso, now = Date.now()) {
	const then = Date.parse(iso);
	if (Number.isNaN(then)) return "never";
	const seconds = Math.max(0, Math.round((now - then) / 1000));
	if (seconds < 45) return "just now";
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	return `${days} d ago`;
}

function errorCode(error) {
	return error instanceof CompanionError || (error && typeof error.code === "string")
		? error.code
		: "internal_error";
}

function errorText(error, port) {
	return describeError(errorCode(error), { port });
}

/**
 * Run a capture action through the service worker. Must be called
 * synchronously from a click or submit handler: the action is queued in the
 * worker and site access is requested in the same tick, so the gesture holds
 * and a popup closed by Chrome's prompt loses nothing (the worker finishes the
 * action from permissions.onAdded).
 */
function runAction(action) {
	const id = crypto.randomUUID();
	const queued = send({ type: "queueAction", id, action });
	const granted = requestOriginAccess(action.origin);
	return (async () => {
		const stored = await queued;
		if (!stored || !stored.ok)
			return { ok: false, reason: (stored && stored.reason) || "bad_request" };
		let ok = false;
		try {
			ok = await granted;
		} catch (_) {
			ok = false;
		}
		if (!ok) {
			await send({ type: "cancelQueued", id });
			return { ok: false, reason: "no_access" };
		}
		return send({ type: "runQueued", id });
	})();
}

function showUnreachable(port, text, title = "Companion not running") {
	show("unreachable");
	setState("Offline", "bad");
	$("unreachable-title").textContent = title;
	$("unreachable-text").textContent =
		text || `Nothing is answering on 127.0.0.1:${port}. Start it in a terminal:`;
}

async function showPair(note = "", { repair = false } = {}) {
	show("pair", ...(repair ? ["repair"] : []));
	setState(repair ? "Pairing rejected" : "Not paired", repair ? "bad" : "");
	$("pair-error").textContent = note;
	if (repair) return;
	try {
		await companion.health(DEFAULT_COMPANION_PORT);
	} catch (error) {
		if (error.code === "unreachable" || error.code === "timeout") {
			// `companion pair` starts the companion itself, so pairing stays available.
			show("unreachable", "pair");
			$("unreachable-title").textContent = "Companion not running";
			$("unreachable-text").textContent =
				`Nothing is answering on 127.0.0.1:${DEFAULT_COMPANION_PORT}. Start it in a terminal, or just run the pair command below:`;
		}
	}
}

function retryWhenStarting(error) {
	if (errorCode(error) !== "starting" || startingRetried) return false;
	startingRetried = true;
	setTimeout(() => init().catch(() => setState("Error", "bad")), 1500);
	return true;
}

async function init() {
	$("start-command").textContent = COMPANION_START_COMMAND;
	$("pair-command").textContent = COMPANION_PAIR_COMMAND;

	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (tab) {
		activeTab = {
			id: tab.id,
			url: tab.url || null,
			origin: instanceOrigin(tab.url || ""),
			incognito: Boolean(tab.incognito)
		};
	}

	const pairing = await getPairing();
	if (!pairing) return showPair();

	try {
		await companion.health(pairing.port);
	} catch (error) {
		if (error.code === "unreachable" || error.code === "timeout")
			return showUnreachable(pairing.port);
		retryWhenStarting(error);
		return showUnreachable(pairing.port, errorText(error, pairing.port), "Companion problem");
	}

	let instances;
	try {
		instances = await companion.listInstances();
	} catch (error) {
		const code = errorCode(error);
		if (code === "unauthorized") {
			// A 401 may come from a stale pairing or from another program on the
			// port, so the stored pairing is kept until a new one succeeds.
			return showPair(errorText(error, pairing.port), { repair: true });
		}
		retryWhenStarting(error);
		return showUnreachable(pairing.port, errorText(error, pairing.port), "Companion problem");
	}

	show("paired");
	setState("Paired", "ok");
	await renderPaired(instances);
}

async function renderPaired(instances) {
	const [needsGrant, status, requests] = await Promise.all([
		getNeedsGrant(),
		getCaptureStatus(),
		getConnectRequests()
	]);
	renderAttention({ needsGrant, status, requests });
	renderInstances(instances);
	await renderConnectTab(instances);
}

function dismissButton(kind, origin, label = "Dismiss") {
	return {
		label,
		className: "ghost small",
		onClick: async () => {
			await send({ type: "dismiss", kind, origin });
			init();
		}
	};
}

function renderAttention({ needsGrant, status, requests }) {
	const list = $("attention");
	list.replaceChildren();
	for (const origin of Object.keys(requests).sort()) {
		list.append(
			attentionRow(origin, "Capture requested. Connect this instance?", [
				{
					label: "Connect",
					className: "small",
					onClick: (event) => {
						const button = event.currentTarget;
						button.disabled = true;
						const pending = runAction({ kind: "approve", origin }); // First: keeps the gesture.
						say(`Connecting ${origin}…`);
						pending.then((result) => {
							say(resultText(origin, result));
							init();
						});
					}
				},
				dismissButton("connect", origin, "Ignore")
			])
		);
	}
	for (const origin of needsGrant) {
		list.append(
			attentionRow(origin, "Needs site access to capture", [
				{
					label: "Allow access",
					className: "small",
					onClick: async () => {
						const granted = requestOriginAccess(origin); // First: keeps the user gesture.
						if (await granted) {
							say(`Access granted for ${origin}.`);
							setTimeout(init, 300);
						}
					}
				},
				dismissButton("grant", origin, "Ignore")
			])
		);
	}
	for (const [origin, entry] of Object.entries(status)) {
		if (!entry || entry.state !== "failed" || needsGrant.includes(origin)) continue;
		list.append(
			attentionRow(origin, `Capture failed: ${describeReason(entry.reason)}`, [
				dismissButton("status", origin)
			])
		);
	}
}

function attentionRow(origin, text, actions) {
	const li = document.createElement("li");
	li.className = "item";
	const dot = document.createElement("span");
	dot.className = "dot warn";
	dot.setAttribute("aria-hidden", "true");
	const main = document.createElement("div");
	main.className = "item-main";
	const name = document.createElement("span");
	name.className = "origin";
	name.textContent = origin;
	name.title = origin;
	const meta = document.createElement("span");
	meta.className = "meta muted";
	meta.textContent = text;
	main.append(name, meta);
	const buttons = document.createElement("div");
	buttons.className = "item-actions";
	for (const { label, className, onClick } of actions) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = className;
		button.textContent = label;
		button.setAttribute("aria-label", `${label} ${origin}`);
		button.addEventListener("click", onClick);
		buttons.append(button);
	}
	li.append(dot, main, buttons);
	return li;
}

function describeInstance(instance) {
	const verification = instance.lastVerification && instance.lastVerification.result;
	const parts = [];
	if (instance.userName) parts.push(instance.userName);
	parts.push(
		instance.lastCapturedAt
			? `captured ${relativeTime(instance.lastCapturedAt)}`
			: "not captured"
	);
	if (!instance.credentialPresent || verification === "rejected")
		parts.push("signed out, refresh");
	const tone = !instance.credentialPresent ? "rejected" : verification || "unknown";
	const label = { accepted: "Accepted", rejected: "Rejected", unknown: "Not verified yet" }[tone];
	return { text: parts.join(" · "), tone, label };
}

function renderInstances(instances) {
	const list = $("instances");
	list.replaceChildren();
	$("instances-empty").hidden = instances.length > 0;
	const template = $("instance-row");
	for (const instance of instances) {
		const origin = instance.instanceUrl;
		const row = template.content.firstElementChild.cloneNode(true);
		const { text, tone, label } = describeInstance(instance);
		const dot = row.querySelector(".dot");
		dot.classList.add(tone);
		dot.removeAttribute("aria-hidden");
		dot.setAttribute("role", "img");
		dot.setAttribute("aria-label", label);
		dot.title = label;
		row.querySelector(".origin").textContent = origin;
		row.querySelector(".origin").title = origin;
		row.querySelector(".meta").textContent = text;

		const refresh = row.querySelector(".refresh");
		refresh.setAttribute("aria-label", `Refresh ${origin}`);
		refresh.addEventListener("click", () => onRefresh(refresh, origin));

		const confirm = row.querySelector(".confirm");
		const revokeLabel = row.querySelector(".check");
		const remove = row.querySelector(".remove");
		remove.setAttribute("aria-label", `Remove ${origin}`);
		remove.addEventListener("click", async () => {
			confirm.hidden = false;
			revokeLabel.hidden = isBuiltInOrigin(origin) || !(await hasOriginAccess(origin));
			row.querySelector(".cancel").focus();
		});
		row.querySelector(".cancel").addEventListener("click", () => {
			confirm.hidden = true;
			remove.focus();
		});
		const confirmRemove = row.querySelector(".confirm-remove");
		confirmRemove.addEventListener("click", () =>
			busy(confirmRemove, () =>
				onRemove(origin, !revokeLabel.hidden && row.querySelector(".revoke").checked)
			)
		);
		list.append(row);
	}
}

/**
 * Connect this tab is offered only on ServiceNow-hosted instances, instances
 * the companion already holds, and sites already granted. Other custom
 * domains go through Add.
 */
async function renderConnectTab(instances) {
	const button = $("connect-tab");
	const { origin, url, incognito } = activeTab;
	let usable = Boolean(origin && url && !incognito && !isSsoHopPage(url));
	if (usable) {
		const known = instances.some((i) => i.instanceUrl === origin);
		usable =
			known || isBuiltInOrigin(origin) || (await hasOriginAccess(origin).catch(() => false));
	}
	button.disabled = !usable;
	button.textContent = usable ? `Connect this tab (${new URL(origin).host})` : "Connect this tab";
	button.title = usable ? "" : "Open a signed-in instance page first";
}

function resultText(origin, result) {
	if (result && result.ok) {
		if (result.userName) return `Connected ${origin} as ${result.userName}.`;
		if (result.waiting === "sign_in")
			return `Sign in on ${origin}; it connects when you are done.`;
		if (result.tabId !== undefined) return `Opened ${origin}. It closes once captured.`;
		return `Connected ${origin}.`;
	}
	const reason = result && result.reason;
	if (reason === "no_access") return `Site access for ${origin} was not granted.`;
	return `Could not capture ${origin}: ${describeReason(reason)}.`;
}

function onRefresh(button, origin) {
	if (button.disabled) return;
	button.disabled = true;
	const pending = runAction({ kind: "openCapture", origin, active: false }); // First: keeps the gesture.
	pending.then((result) => {
		button.disabled = false;
		say(
			result && result.ok
				? `Refreshing ${origin} in a background tab. It closes once captured.`
				: resultText(origin, result)
		);
	});
}

async function onRemove(origin, revoke) {
	try {
		await companion.deleteInstance(origin);
	} catch (error) {
		return say(errorText(error, (await getPairing())?.port));
	}
	await send({ type: "dismiss", kind: "status", origin });
	if (revoke) {
		try {
			await revokeOriginAccess(origin);
		} catch (_) {
			// Access stays granted; nothing else depends on it.
		}
	}
	say(`Removed ${origin}.`);
	await init();
	$("instances-title").focus();
}

$("connect-tab").addEventListener("click", (event) => {
	const button = event.currentTarget;
	const { id, origin } = activeTab;
	if (!origin || button.disabled) return;
	button.disabled = true;
	const pending = runAction({ kind: "connectTab", origin, tabId: id }); // First: keeps the gesture.
	say(`Capturing ${origin}…`);
	pending.then((result) => {
		say(resultText(origin, result));
		init();
	});
});

$("add-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const submit = $("add-form").querySelector("button[type=submit]");
	const origin = parseInstanceInput($("add-url").value);
	if (!origin) {
		$("add-error").textContent = "Enter an https instance URL, a host, or an instance name.";
		return;
	}
	if (submit.disabled) return;
	submit.disabled = true;
	const pending = runAction({ kind: "openCapture", origin, active: true }); // First: keeps the gesture.
	$("add-error").textContent = "";
	pending.then((result) => {
		submit.disabled = false;
		if (result && result.ok) $("add-url").value = "";
		else $("add-error").textContent = resultText(origin, result);
	});
});

$("pair-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const submit = $("pair-form").querySelector("button[type=submit]");
	busy(submit, async () => {
		const parsed = parsePairingCode($("pair-code").value);
		if (!parsed) {
			$("pair-error").textContent =
				"Enter the code as printed, for example 47600-K7QF-M2XD-9WRT.";
			return;
		}
		$("pair-error").textContent = "";
		say("Pairing…");
		try {
			const pairing = await companion.completePairing(parsed);
			await setPairing(pairing);
		} catch (error) {
			say("");
			$("pair-error").textContent = errorText(error, parsed.port);
			return;
		}
		$("pair-code").value = "";
		say("Paired.");
		startingRetried = false;
		await send({ type: "refreshBadge" });
		await init();
	});
});

$("unpair").addEventListener("click", (event) =>
	busy(event.currentTarget, async () => {
		try {
			await companion.unpair();
		} catch (_) {
			// Forget the pairing locally even if the companion is down; it then
			// stays on the companion until it is evicted or removed there.
		}
		await clearPairing();
		say("Unpaired.");
		await init();
	})
);

$("retry").addEventListener("click", () => {
	startingRetried = false;
	init();
});

function copyButton(buttonId, text) {
	$(buttonId).addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(text);
			say("Copied.");
		} catch (_) {
			say("Copy failed; select the command instead.");
		}
	});
}
copyButton("copy-start", COMPANION_START_COMMAND);
copyButton("copy-pair", COMPANION_PAIR_COMMAND);

init().catch(() => setState("Error", "bad"));
