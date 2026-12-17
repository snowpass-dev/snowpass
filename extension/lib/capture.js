/**
 * Credential capture, driven entirely from the service worker.
 *
 * Consent: a tab that reaches the capture URL
 * (`/login.do?sysparm_url=/snmcp_capture`, or the capture page itself) is only
 * allowed to capture when one of these holds, checked once when the tab first
 * gets there:
 *   - 'companion': the MCP server registered a capture intent for the origin
 *     with the companion (GET /companion/capture-intents);
 *   - 'local': the user asked for it in the popup (Connect, Refresh, Add, or
 *     Connect on a "Connect <origin>?" row);
 *   - 'known': the companion already holds this instance (a refresh).
 * Anything else only records a "Connect <origin>?" request for the popup and
 * sets the badge. Nothing is read from the page.
 *
 * 1. An allowed tab is marked pending (per tab). Only tabs with an intent, or
 *    that the extension opened, are closed after a successful capture.
 * 2. When that tab finishes loading a page on the same origin that is not an
 *    SSO/MFA/logout hop, pageProbe runs in the page (world MAIN, top frame):
 *    it reads g_ck (falling back to fetching /navpage.do) and confirms it
 *    against /api/now/ui/user/current_user.
 * 3. The instance cookies are read with chrome.cookies, and token + cookie +
 *    userName are POSTed to the companion.
 * 4. Success or a real failure clears the tab's mark; a failed tab is never
 *    closed later.
 *
 * Incognito tabs are ignored. chrome is read at call time so tests can
 * install a stub.
 */

import { CAPTURE_ATTEMPTS, CAPTURE_RETRY_DELAY_MS, PROBE_FETCH_TIMEOUT_MS } from "./constants.js";
import { describeReason } from "./messages.js";
import { captureUrl, classifyPage, instanceOrigin, isSsoHopPage } from "./pageClassifier.js";
import { hasOriginAccess } from "./permissions.js";
import {
	addConnectRequest,
	addLocalIntent,
	addNeedsGrant,
	clearPending,
	consumeLocalIntent,
	getCaptureStatus,
	getConnectRequests,
	getNeedsGrant,
	getPairing,
	hasLocalIntent,
	listPending,
	mayCloseOnSuccess,
	removeConnectRequest,
	removeNeedsGrant,
	setCaptureStatus,
	setPending,
	setPendingIfAbsent,
	takeQueuedActions,
	touchPending
} from "./storage.js";

export { describeReason };

const chromeApi = () => globalThis.chrome;

/**
 * Runs inside the instance page (world MAIN). chrome.scripting serializes it,
 * so it must not reference anything outside its own body; values come in as
 * arguments and only plain data goes out.
 */
export async function pageProbe(expectedOrigin, timeoutMs) {
	if (location.origin !== expectedOrigin) return { ok: false, reason: "origin_mismatch" };
	const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000;
	const fieldValue = (selector) => {
		const el = document.querySelector(selector);
		return el && typeof el.value === "string" ? el.value : "";
	};
	let token = "";
	try {
		if (typeof window.g_ck === "string") token = window.g_ck;
		else if (window.NOW && typeof window.NOW.g_ck === "string") token = window.NOW.g_ck;
	} catch (_) {
		token = "";
	}
	if (!token) token = fieldValue("#sysparm_ck") || fieldValue('input[name="sysparm_ck"]');

	if (!token) {
		// Pages such as the /snmcp_capture "not found" page may not define g_ck;
		// the classic UI shell always does.
		try {
			const nav = await fetch("/navpage.do", {
				credentials: "same-origin",
				cache: "no-store",
				signal: AbortSignal.timeout(limit)
			});
			let landed = "";
			try {
				landed = new URL(nav.url || "/navpage.do", location.origin).pathname;
			} catch (_) {
				landed = "";
			}
			// A redirect to a login page carries only an anonymous token.
			if (nav.ok && !/^\/(?:login|logout|saml|sso)/i.test(landed)) {
				const html = await nav.text();
				const match = /\bg_ck\s*=\s*['"]([^'"\s]{1,1024})['"]/.exec(html);
				if (match) token = match[1];
			}
		} catch (_) {
			token = "";
		}
	}
	if (!token || token.length > 1024) return { ok: false, reason: "no_token" };

	let response;
	try {
		response = await fetch("/api/now/ui/user/current_user", {
			headers: { Accept: "application/json", "X-UserToken": token },
			credentials: "same-origin",
			cache: "no-store",
			signal: AbortSignal.timeout(limit)
		});
	} catch (_) {
		return { ok: false, reason: "probe_network" };
	}
	if (response.status === 401 || response.status === 403) {
		return { ok: false, reason: "unauthenticated" };
	}
	if (!response.ok) return { ok: false, reason: `probe_http_${response.status}` };
	let body = null;
	try {
		body = await response.json();
	} catch (_) {
		return { ok: false, reason: "probe_bad_response" };
	}
	const user = body && typeof body === "object" ? body.result : null;
	const userName = user && typeof user.user_name === "string" ? user.user_name : "";
	const userSysId = user && typeof user.user_sys_id === "string" ? user.user_sys_id : "";
	// A user name or sys_id proves a session; the anonymous user is "guest".
	if ((!userName && !userSysId) || userName.toLowerCase() === "guest") {
		return { ok: false, reason: "unauthenticated" };
	}
	return { ok: true, token, userName: userName.slice(0, 256) };
}

/** Shape-check what came back from the page; the page is not trusted blindly. */
export function validateProbeResult(value) {
	if (!value || typeof value !== "object") return { ok: false, reason: "probe_failed" };
	if (value.ok !== true) {
		return {
			ok: false,
			reason: typeof value.reason === "string" ? value.reason.slice(0, 64) : "probe_failed"
		};
	}
	if (typeof value.token !== "string" || !value.token || value.token.length > 1024) {
		return { ok: false, reason: "no_token" };
	}
	const userName = typeof value.userName === "string" ? value.userName.slice(0, 256) : "";
	return { ok: true, token: value.token, userName: userName || null };
}

/** `name=value; name2=value2` from chrome.cookies.getAll results, or null. */
export function buildCookieHeader(cookies) {
	if (!Array.isArray(cookies)) return null;
	const parts = cookies
		.filter((c) => c && typeof c.name === "string" && c.name && typeof c.value === "string")
		.map((c) => `${c.name}=${c.value}`);
	return parts.length ? parts.join("; ") : null;
}

/**
 * Cookies the browser would send to the instance's REST API: those for `/`
 * (including parent-domain, Secure and HttpOnly ones) plus those scoped to
 * `/api` paths. Deduplicated by name, domain and path; longest path first,
 * as the browser orders them.
 */
export async function collectCookies(origin) {
	const { cookies } = chromeApi();
	const lists = await Promise.all([
		cookies.getAll({ url: `${origin}/` }),
		cookies.getAll({ url: `${origin}/api/now/` })
	]);
	const seen = new Set();
	const merged = [];
	for (const list of lists) {
		for (const c of Array.isArray(list) ? list : []) {
			if (!c || typeof c.name !== "string") continue;
			const key = `${c.name}\u0000${c.domain || ""}\u0000${c.path || "/"}`;
			if (seen.has(key)) continue;
			seen.add(key);
			merged.push(c);
		}
	}
	const pathLength = (c) => (typeof c.path === "string" ? c.path.length : 1);
	return merged
		.map((c, index) => ({ c, index }))
		.sort((a, b) => pathLength(b.c) - pathLength(a.c) || a.index - b.index)
		.map(({ c }) => c);
}

/**
 * Badge shows "!" while any origin waits for the user (connect request, site
 * access) or its last capture failed.
 */
export async function refreshBadge() {
	const { action } = chromeApi();
	const [needsGrant, status, requests] = await Promise.all([
		getNeedsGrant(),
		getCaptureStatus(),
		getConnectRequests()
	]);
	const failed = Object.entries(status).filter(([, s]) => s && s.state === "failed");
	const lines = [
		...Object.keys(requests)
			.sort()
			.map((origin) => `${origin}: capture requested, open the popup to connect`),
		...needsGrant.map((origin) => `${origin}: allow access in the popup`),
		...failed.map(([origin, s]) => `${origin}: capture failed (${describeReason(s.reason)})`)
	];
	if (lines.length) {
		await action.setBadgeBackgroundColor({ color: "#c5221f" });
		await action.setBadgeText({ text: "!" });
		await action.setTitle({ title: `MCP Connector for ServiceNow\n${lines.join("\n")}` });
	} else {
		await action.setBadgeText({ text: "" });
		await action.setTitle({ title: "MCP Connector for ServiceNow" });
	}
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when the companion has an unexpired capture intent for `origin`. */
async function hasCompanionIntent(companion, origin, now = Date.now()) {
	if (!companion || typeof companion.getCaptureIntents !== "function") return false;
	let intents;
	try {
		intents = await companion.getCaptureIntents();
	} catch (_) {
		return false;
	}
	if (!Array.isArray(intents)) return false;
	return intents.some((intent) => {
		if (!intent || typeof intent.instanceUrl !== "string") return false;
		if (instanceOrigin(intent.instanceUrl) !== origin) return false;
		const expiresAt = Date.parse(intent.expiresAt);
		return Number.isFinite(expiresAt) && expiresAt > now;
	});
}

/** True when the companion already holds credentials for `origin`. */
async function isKnownInstance(companion, origin) {
	if (!companion || typeof companion.listInstances !== "function") return false;
	try {
		const instances = await companion.listInstances();
		return (
			Array.isArray(instances) &&
			instances.some(
				(i) =>
					i &&
					typeof i.instanceUrl === "string" &&
					instanceOrigin(i.instanceUrl) === origin
			)
		);
	} catch (_) {
		return false;
	}
}

/**
 * Why a tab at the capture URL for `origin` may capture, or null.
 * Returns { auth, closeOnSuccess }.
 */
export async function authorizeCapture(companion, origin) {
	if (await hasCompanionIntent(companion, origin)) {
		return { auth: "companion", closeOnSuccess: true };
	}
	if (await hasLocalIntent(origin)) return { auth: "local", closeOnSuccess: true };
	if (await isKnownInstance(companion, origin)) return { auth: "known", closeOnSuccess: false };
	return null;
}

/**
 * Create the capture engine. `companion` is a client from companion.js.
 * Each tab captures on its own: a job runs at most once per tab at a time.
 */
export function createCapturer({
	companion,
	sleep = defaultSleep,
	attempts = CAPTURE_ATTEMPTS,
	delayMs = CAPTURE_RETRY_DELAY_MS,
	probeTimeoutMs = PROBE_FETCH_TIMEOUT_MS
} = {}) {
	const inFlight = new Map();
	const tabQueues = new Map();

	async function tabExists(tabId) {
		try {
			await chromeApi().tabs.get(tabId);
			return true;
		} catch (_) {
			return false;
		}
	}

	async function probe(tabId, origin) {
		let result = { ok: false, reason: "probe_failed" };
		for (let attempt = 1; attempt <= attempts; attempt += 1) {
			try {
				const results = await chromeApi().scripting.executeScript({
					target: { tabId, frameIds: [0] },
					world: "MAIN",
					func: pageProbe,
					args: [origin, probeTimeoutMs]
				});
				result = validateProbeResult(results && results[0] && results[0].result);
			} catch (_) {
				if (!(await tabExists(tabId))) return { ok: false, reason: "tab_gone" };
				result = { ok: false, reason: "script_failed" };
			}
			if (result.ok || result.reason === "origin_mismatch") return result;
			if (attempt < attempts) await sleep(delayMs);
		}
		return result;
	}

	async function fail(tabId, origin, reason) {
		// The capture is over for this tab: it is never closed later (review H2).
		await clearPending(tabId);
		await setCaptureStatus(origin, { state: "failed", reason });
		await refreshBadge();
		return { ok: false, reason };
	}

	async function run(tabId, origin, { closeOnSuccess, pending }) {
		if (!(await getPairing())) return fail(tabId, origin, "not_paired");

		let tab;
		try {
			tab = await chromeApi().tabs.get(tabId);
		} catch (_) {
			await clearPending(tabId);
			return { ok: false, reason: "tab_gone" };
		}
		if (tab.incognito) {
			await clearPending(tabId);
			return { ok: false, reason: "incognito" };
		}
		if (instanceOrigin(tab.url) !== origin) return { ok: false, reason: "origin_changed" };

		const probed = await probe(tabId, origin);
		if (!probed.ok) {
			if (probed.reason === "origin_mismatch") return { ok: false, reason: "origin_changed" };
			if (probed.reason === "tab_gone") {
				await clearPending(tabId);
				return { ok: false, reason: "tab_gone" };
			}
			// A pending tab may still be signing in on a same-origin page.
			if (pending && probed.reason === "unauthenticated") {
				return { ok: false, reason: "unauthenticated" };
			}
			return fail(tabId, origin, probed.reason);
		}

		let cookie = null;
		try {
			cookie = buildCookieHeader(await collectCookies(origin));
		} catch (_) {
			return fail(tabId, origin, "no_access");
		}

		try {
			await companion.writeCredential({
				instanceUrl: origin,
				token: probed.token,
				cookie,
				userName: probed.userName
			});
		} catch (error) {
			return fail(tabId, origin, (error && error.code) || "write_failed");
		}

		await clearPending(tabId);
		await consumeLocalIntent(origin);
		await removeConnectRequest(origin);
		await removeNeedsGrant([origin]);
		await setCaptureStatus(origin, { state: "ok", userName: probed.userName });
		await refreshBadge();
		if (closeOnSuccess) {
			try {
				// Close only if the tab is still on the instance it captured.
				const current = await chromeApi().tabs.get(tabId);
				if (instanceOrigin(current.url) === origin) await chromeApi().tabs.remove(tabId);
			} catch (_) {
				// Already closed.
			}
		}
		return { ok: true, userName: probed.userName };
	}

	return {
		companion,

		/**
		 * Capture `origin` from `tabId`. Resolves { ok, reason?, userName? }.
		 * `pending` means the tab is a pending capture tab (not a popup click).
		 */
		captureTab(tabId, origin, { closeOnSuccess = false, pending = false } = {}) {
			const existing = inFlight.get(tabId);
			if (existing && existing.origin === origin) return existing.job;
			const job = run(tabId, origin, { closeOnSuccess, pending }).finally(() => {
				if (inFlight.get(tabId)?.job === job) inFlight.delete(tabId);
			});
			inFlight.set(tabId, { origin, job });
			return job;
		},

		/** Run `fn` after earlier tab-event handling for `tabId` has finished. */
		serializeTab(tabId, fn) {
			const previous = tabQueues.get(tabId) || Promise.resolve();
			const next = previous.then(fn, fn);
			const settled = next.catch(() => {});
			tabQueues.set(tabId, settled);
			settled.then(() => {
				if (tabQueues.get(tabId) === settled) tabQueues.delete(tabId);
			});
			return next;
		}
	};
}

async function noteNeedsGrant(origin) {
	await addNeedsGrant(origin);
	await refreshBadge();
}

async function noteConnectRequest(origin, tabId) {
	await addConnectRequest(origin, tabId);
	await refreshBadge();
}

/**
 * Decide what a tab event means. Resolves null, or the capture to start as
 * { tabId, origin, closeOnSuccess }. Runs serialized per tab.
 */
async function decideTabUpdate(capturer, tabId, changeInfo, tab) {
	const complete = changeInfo.status === "complete";
	const url = changeInfo.url || (complete && tab && tab.url) || null;
	if (!url) return null;
	const origin = instanceOrigin(url);
	if (!origin) return null;

	const page = classifyPage(url);
	let marker = await touchPending(tabId, origin);
	if (page && !marker) {
		const allowed = await authorizeCapture(capturer.companion, origin);
		const access = await hasOriginAccess(origin);
		if (!allowed) {
			// Never a capture, and never a site-access prompt for an origin
			// nobody asked for; only a request the user can accept.
			if (access) await noteConnectRequest(origin, tabId);
			return null;
		}
		// Keeps a marker written meanwhile (openCaptureTab for this very tab).
		marker = await setPendingIfAbsent(tabId, origin, allowed);
		if (!access) {
			if (allowed.auth !== "known") await noteNeedsGrant(origin);
			return null;
		}
	}
	if (!complete || !marker) return null;
	if ((page && page.kind === "loginBounce") || isSsoHopPage(url)) return null;
	if (!(await hasOriginAccess(origin))) {
		if (marker.auth !== "known") await noteNeedsGrant(origin);
		return null;
	}
	return { tabId, origin, closeOnSuccess: mayCloseOnSuccess(marker) };
}

/**
 * chrome.tabs.onUpdated. Marks allowed capture tabs pending, records a
 * connect request for the rest, and captures a pending tab once it settles on
 * a non-SSO page of the same origin.
 */
export async function handleTabUpdate(capturer, tabId, changeInfo, tab) {
	if (!changeInfo || (changeInfo.status !== "complete" && !changeInfo.url)) return null;
	if (tab && tab.incognito) return null;
	const next = await capturer.serializeTab(tabId, () =>
		decideTabUpdate(capturer, tabId, changeInfo, tab)
	);
	if (!next) return null;
	return capturer.captureTab(next.tabId, next.origin, {
		closeOnSuccess: next.closeOnSuccess,
		pending: true
	});
}

/** Pending tabs of `origin` that sit on a landing page can capture now. */
async function resumePendingTabs(capturer, origins) {
	const jobs = [];
	for (const marker of await listPending()) {
		if (origins && !origins.includes(marker.origin)) continue;
		if (!(await hasOriginAccess(marker.origin))) continue;
		let tab;
		try {
			tab = await chromeApi().tabs.get(marker.tabId);
		} catch (_) {
			await clearPending(marker.tabId);
			continue;
		}
		const page = classifyPage(tab.url);
		if (
			tab.status === "complete" &&
			instanceOrigin(tab.url) === marker.origin &&
			!(page && page.kind === "loginBounce") &&
			!isSsoHopPage(tab.url)
		) {
			jobs.push(
				capturer.captureTab(marker.tabId, marker.origin, {
					closeOnSuccess: mayCloseOnSuccess(marker),
					pending: true
				})
			);
		}
	}
	return Promise.all(jobs);
}

/**
 * chrome.permissions.onAdded. Clears needsGrant for newly granted origins,
 * runs popup actions that were waiting for access, and captures pending tabs
 * that already sit on a landing page.
 */
export async function handlePermissionsAdded(capturer) {
	const needsGrant = await getNeedsGrant();
	const nowGranted = [];
	for (const origin of needsGrant) {
		if (await hasOriginAccess(origin)) nowGranted.push(origin);
	}
	if (nowGranted.length) await removeNeedsGrant(nowGranted);
	await refreshBadge();

	const actions = runQueuedActions(capturer, (action) => hasOriginAccess(action.origin));
	const captures = resumePendingTabs(capturer);
	const [, results] = await Promise.all([actions, captures]);
	return results;
}

/** Open the capture URL for `origin` in a new tab and mark it pending. */
export async function openCaptureTab(origin, { active = false } = {}) {
	if (!origin || instanceOrigin(origin) !== origin) return { ok: false, reason: "bad_instance" };
	// The intent goes first: the new tab's first update can beat setPending.
	await addLocalIntent(origin);
	const tab = await chromeApi().tabs.create({ url: captureUrl(origin), active });
	await setPending(tab.id, origin, { auth: "local", closeOnSuccess: true });
	return { ok: true, tabId: tab.id };
}

/** "Connect this tab": capture from a tab the user is already signed in on. */
export async function connectTab(capturer, tabId) {
	let tab;
	try {
		tab = await chromeApi().tabs.get(tabId);
	} catch (_) {
		return { ok: false, reason: "tab_gone" };
	}
	if (tab.incognito) return { ok: false, reason: "incognito" };
	const origin = instanceOrigin(tab.url);
	if (!origin) return { ok: false, reason: "not_instance" };
	if (isSsoHopPage(tab.url)) return { ok: false, reason: "sso_page" };
	if (!(await hasOriginAccess(origin))) return { ok: false, reason: "no_access" };
	return capturer.captureTab(tabId, origin, { closeOnSuccess: false });
}

/**
 * The user accepted a "Connect <origin>?" request. Capture from the tab that
 * asked if it is still on that instance, otherwise open a capture tab.
 */
export async function approveConnectRequest(capturer, origin) {
	if (!origin || instanceOrigin(origin) !== origin) return { ok: false, reason: "bad_instance" };
	if (!(await hasOriginAccess(origin))) return { ok: false, reason: "no_access" };
	const requests = await getConnectRequests();
	const request = requests[origin];
	await removeConnectRequest(origin);
	await addLocalIntent(origin);
	await refreshBadge();

	let tab = null;
	if (request && Number.isInteger(request.tabId)) {
		try {
			tab = await chromeApi().tabs.get(request.tabId);
		} catch (_) {
			tab = null;
		}
	}
	if (!tab || tab.incognito || instanceOrigin(tab.url) !== origin) {
		return openCaptureTab(origin, { active: true });
	}
	const page = classifyPage(tab.url);
	// Close it afterwards only if it is still a bare capture/login page.
	await setPending(tab.id, origin, { auth: "local", closeOnSuccess: Boolean(page) });
	if (
		tab.status === "complete" &&
		!(page && page.kind === "loginBounce") &&
		!isSsoHopPage(tab.url)
	) {
		return capturer.captureTab(tab.id, origin, {
			closeOnSuccess: Boolean(page),
			pending: true
		});
	}
	return { ok: true, waiting: "sign_in" };
}

/* Popup actions, run by the service worker so a closing popup loses nothing. */

/** A well-formed popup action, or null. */
export function validateAction(action) {
	if (!action || typeof action !== "object") return null;
	const origin = typeof action.origin === "string" ? action.origin : "";
	if (!origin || instanceOrigin(origin) !== origin) return null;
	switch (action.kind) {
		case "openCapture":
			return { kind: "openCapture", origin, active: action.active === true };
		case "connectTab":
			return Number.isInteger(action.tabId)
				? { kind: "connectTab", origin, tabId: action.tabId }
				: null;
		case "approve":
			return { kind: "approve", origin };
		default:
			return null;
	}
}

/** Execute one validated action. */
export async function executeAction(capturer, action) {
	switch (action.kind) {
		case "openCapture":
			return openCaptureTab(action.origin, { active: action.active });
		case "connectTab": {
			// The tab must still show the origin the user saw in the popup.
			let tab;
			try {
				tab = await chromeApi().tabs.get(action.tabId);
			} catch (_) {
				return { ok: false, reason: "tab_gone" };
			}
			if (instanceOrigin(tab.url) !== action.origin)
				return { ok: false, reason: "origin_changed" };
			return connectTab(capturer, action.tabId);
		}
		case "approve":
			return approveConnectRequest(capturer, action.origin);
		default:
			return { ok: false, reason: "bad_request" };
	}
}

const runningActions = new Map();

/** Take the queued actions `select` accepts and run each exactly once. */
export async function runQueuedActions(capturer, select) {
	const taken = await takeQueuedActions(select);
	return Promise.all(
		taken.map(({ id, action }) => {
			const job = executeAction(capturer, action).finally(() => {
				setTimeout(() => runningActions.delete(id), 30000);
			});
			runningActions.set(id, job);
			return job;
		})
	);
}

/**
 * The popup's follow-up once Chrome granted (or already had) access: run the
 * action if permissions.onAdded has not, or join the run already going.
 */
export async function runQueuedAction(capturer, id) {
	const [result] = await runQueuedActions(capturer, (_, entryId) => entryId === id);
	if (result) return result;
	const running = runningActions.get(id);
	if (running) return running;
	return { ok: false, reason: "action_expired" };
}

/** The popup's follow-up when access was refused. */
export async function cancelQueuedAction(id) {
	await takeQueuedActions((_, entryId) => entryId === id);
	return { ok: true };
}
