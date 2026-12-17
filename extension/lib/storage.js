/**
 * Extension state.
 *
 * chrome.storage.local: `pairing` = { port, token, pairingId } — the only
 *   secret the extension keeps, and only the companion credential.
 * chrome.storage.session (cleared when the browser closes):
 *   `pending:<tabId>` = { origin, setAt, createdAt, auth, closeOnSuccess } — a tab allowed
 *     to capture `origin` once sign-in finishes; ignored after PENDING_TTL_MS.
 *     `auth` says why it is allowed: 'companion' (an MCP capture intent),
 *     'local' (the user asked in the popup) or 'known' (the companion already
 *     holds this instance).
 *   `localIntents` = { [origin]: expiresAt } — captures the user asked for.
 *   `connectRequests` = { [origin]: { tabId, at } } — a tab reached the
 *     capture URL without any intent; the popup asks "Connect <origin>?".
 *   `needsGrant` = { [origin]: setAt } — an intended capture is waiting for
 *     host permission.
 *   `queuedActions` = { [id]: { action, at } } — popup actions waiting for
 *     Chrome's site-access prompt.
 *   `captureStatus` = { [origin]: { state, reason, at } } — last capture
 *     outcome per origin, for the popup and badge. Never holds secrets.
 *
 * chrome is read at call time so tests can install a stub.
 */

import {
	EXT_TOKEN_PREFIX,
	LOCAL_INTENT_TTL_MS,
	PENDING_MAX_AGE_MS,
	PENDING_TTL_MS,
	QUEUED_ACTION_TTL_MS
} from "./constants.js";

const PAIRING_KEY = "pairing";
const PENDING_PREFIX = "pending:";
const NEEDS_GRANT_KEY = "needsGrant";
const STATUS_KEY = "captureStatus";
const LOCAL_INTENTS_KEY = "localIntents";
const CONNECT_REQUESTS_KEY = "connectRequests";
const QUEUED_ACTIONS_KEY = "queuedActions";

const AUTH_KINDS = new Set(["companion", "local", "known"]);

const local = () => globalThis.chrome.storage.local;
const session = () => globalThis.chrome.storage.session;

// Read-modify-write updates within this service worker run one at a time, so
// two tab events cannot drop each other's changes.
let queue = Promise.resolve();
function serialized(fn) {
	const run = queue.then(fn, fn);
	queue = run.catch(() => {});
	return run;
}

export function isValidPort(port) {
	return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function isValidPairing(value) {
	return Boolean(
		value &&
		typeof value === "object" &&
		isValidPort(value.port) &&
		typeof value.token === "string" &&
		value.token.startsWith(EXT_TOKEN_PREFIX) &&
		value.token.length > EXT_TOKEN_PREFIX.length &&
		typeof value.pairingId === "string" &&
		value.pairingId.length > 0
	);
}

export async function getPairing() {
	const { [PAIRING_KEY]: value } = await local().get(PAIRING_KEY);
	return isValidPairing(value) ? value : null;
}

export async function setPairing({ port, token, pairingId }) {
	const value = { port, token, pairingId };
	if (!isValidPairing(value)) throw new Error("Invalid pairing");
	await local().set({ [PAIRING_KEY]: value });
}

export async function clearPairing() {
	await local().remove(PAIRING_KEY);
}

/** True when a pending marker is well formed and younger than the TTL. */
export function isPendingFresh(marker, now = Date.now()) {
	if (!marker || typeof marker !== "object") return false;
	if (typeof marker.origin !== "string" || !Number.isFinite(marker.setAt)) return false;
	const age = now - marker.setAt;
	const lifetime = now - createdAt(marker);
	return age >= 0 && age < PENDING_TTL_MS && lifetime >= 0 && lifetime < PENDING_MAX_AGE_MS;
}

/** When a marker was first written (setAt for markers from before createdAt). */
export function createdAt(marker) {
	return Number.isFinite(marker.createdAt) ? marker.createdAt : marker.setAt;
}

/** True while a capture may still close the marker's tab. */
export function mayCloseOnSuccess(marker, now = Date.now()) {
	return Boolean(marker && marker.closeOnSuccess && now - createdAt(marker) < PENDING_TTL_MS);
}

/**
 * Mark `tabId` as allowed to capture `origin`. The marker is written as given;
 * use touchPending to keep an existing one alive.
 */
export function setPending(
	tabId,
	origin,
	{ auth = "local", closeOnSuccess = false } = {},
	now = Date.now()
) {
	return serialized(async () => {
		const marker = {
			origin,
			setAt: now,
			createdAt: now,
			auth: AUTH_KINDS.has(auth) ? auth : "local",
			closeOnSuccess: Boolean(closeOnSuccess)
		};
		await session().set({ [PENDING_PREFIX + tabId]: marker });
		return marker;
	});
}

/**
 * Write a marker unless a fresh one for the same origin exists; returns the
 * marker in effect. Atomic with the other marker updates.
 */
export function setPendingIfAbsent(tabId, origin, options = {}, now = Date.now()) {
	return serialized(async () => {
		const key = PENDING_PREFIX + tabId;
		const { [key]: existing } = await session().get(key);
		if (isPendingFresh(existing, now) && existing.origin === origin) return existing;
		const marker = {
			origin,
			setAt: now,
			createdAt: now,
			auth: AUTH_KINDS.has(options.auth) ? options.auth : "local",
			closeOnSuccess: Boolean(options.closeOnSuccess)
		};
		await session().set({ [key]: marker });
		return marker;
	});
}

/**
 * Refresh setAt of a fresh marker for the same origin. Returns the marker, or
 * null when there is none (a marker for another origin is left alone).
 */
export function touchPending(tabId, origin, now = Date.now()) {
	return serialized(async () => {
		const key = PENDING_PREFIX + tabId;
		const { [key]: existing } = await session().get(key);
		if (!isPendingFresh(existing, now) || existing.origin !== origin) return null;
		const marker = { ...existing, setAt: now };
		await session().set({ [key]: marker });
		return marker;
	});
}

/** Move a marker when Chrome swaps one tab for another (prerender, instant). */
export function movePending(fromTabId, toTabId) {
	return serialized(async () => {
		const from = PENDING_PREFIX + fromTabId;
		const { [from]: marker } = await session().get(from);
		if (marker === undefined) return;
		await session().remove(from);
		await session().set({ [PENDING_PREFIX + toTabId]: marker });
	});
}

/** The fresh pending marker for `tabId`, or null (a stale one is cleared). */
export async function getPending(tabId, now = Date.now()) {
	const key = PENDING_PREFIX + tabId;
	const { [key]: marker } = await session().get(key);
	if (marker === undefined) return null;
	if (isPendingFresh(marker, now)) return marker;
	await session().remove(key);
	return null;
}

export function clearPending(tabId) {
	return serialized(() => session().remove(PENDING_PREFIX + tabId));
}

/** All fresh pending markers as [{ tabId, ...marker }]; stale ones are cleared. */
export async function listPending(now = Date.now()) {
	const all = await session().get(null);
	const fresh = [];
	const stale = [];
	for (const [key, marker] of Object.entries(all)) {
		if (!key.startsWith(PENDING_PREFIX)) continue;
		const tabId = Number(key.slice(PENDING_PREFIX.length));
		if (Number.isInteger(tabId) && isPendingFresh(marker, now))
			fresh.push({ tabId, ...marker });
		else stale.push(key);
	}
	if (stale.length) await session().remove(stale);
	return fresh;
}

async function updateMap(key, mutate) {
	return serialized(async () => {
		const { [key]: current } = await session().get(key);
		const next = mutate({ ...(current && typeof current === "object" ? current : {}) });
		await session().set({ [key]: next });
		return next;
	});
}

export async function getNeedsGrant() {
	const { [NEEDS_GRANT_KEY]: value } = await session().get(NEEDS_GRANT_KEY);
	return value && typeof value === "object" ? Object.keys(value).sort() : [];
}

export function addNeedsGrant(origin, now = Date.now()) {
	return updateMap(NEEDS_GRANT_KEY, (map) => ({ ...map, [origin]: now }));
}

export function removeNeedsGrant(origins) {
	if (!Array.isArray(origins)) origins = [origins];
	return updateMap(NEEDS_GRANT_KEY, (map) => {
		for (const origin of origins) delete map[origin];
		return map;
	});
}

export async function getCaptureStatus() {
	const { [STATUS_KEY]: value } = await session().get(STATUS_KEY);
	return value && typeof value === "object" ? value : {};
}

/** Record the last capture outcome for `origin`: state 'ok' | 'failed'. */
export function setCaptureStatus(
	origin,
	{ state, reason = null, userName = null },
	now = Date.now()
) {
	return updateMap(STATUS_KEY, (map) => ({
		...map,
		[origin]: { state, reason, userName, at: now }
	}));
}

export function clearCaptureStatus(origin) {
	return updateMap(STATUS_KEY, (map) => {
		delete map[origin];
		return map;
	});
}

/* Local capture intents: the user asked for a capture of `origin` in the popup. */

export function addLocalIntent(origin, now = Date.now(), ttlMs = LOCAL_INTENT_TTL_MS) {
	return updateMap(LOCAL_INTENTS_KEY, (map) => ({ ...map, [origin]: now + ttlMs }));
}

export async function hasLocalIntent(origin, now = Date.now()) {
	const { [LOCAL_INTENTS_KEY]: map } = await session().get(LOCAL_INTENTS_KEY);
	const expiresAt = map && typeof map === "object" ? map[origin] : undefined;
	return Number.isFinite(expiresAt) && expiresAt > now;
}

/** Remove the intent for `origin` and any expired ones. */
export function consumeLocalIntent(origin, now = Date.now()) {
	return updateMap(LOCAL_INTENTS_KEY, (map) => {
		delete map[origin];
		for (const [key, expiresAt] of Object.entries(map)) {
			if (!Number.isFinite(expiresAt) || expiresAt <= now) delete map[key];
		}
		return map;
	});
}

/* Connect requests: a tab reached the capture URL without an intent. */

export async function getConnectRequests() {
	const { [CONNECT_REQUESTS_KEY]: value } = await session().get(CONNECT_REQUESTS_KEY);
	return value && typeof value === "object" ? value : {};
}

export function addConnectRequest(origin, tabId, now = Date.now()) {
	return updateMap(CONNECT_REQUESTS_KEY, (map) => ({ ...map, [origin]: { tabId, at: now } }));
}

export function removeConnectRequest(origin) {
	return updateMap(CONNECT_REQUESTS_KEY, (map) => {
		delete map[origin];
		return map;
	});
}

/* Popup actions queued while Chrome's site-access prompt is open. */

export function queueAction(id, action, now = Date.now()) {
	return updateMap(QUEUED_ACTIONS_KEY, (map) => ({ ...map, [id]: { action, at: now } }));
}

function isQueuedFresh(entry, now) {
	return Boolean(
		entry &&
		typeof entry === "object" &&
		entry.action &&
		Number.isFinite(entry.at) &&
		now - entry.at >= 0 &&
		now - entry.at < QUEUED_ACTION_TTL_MS
	);
}

/**
 * Remove and return the fresh queued actions `select(action, id)` accepts, so
 * each action is taken exactly once. Stale entries are dropped.
 */
export function takeQueuedActions(select, now = Date.now()) {
	return serialized(async () => {
		const { [QUEUED_ACTIONS_KEY]: current } = await session().get(QUEUED_ACTIONS_KEY);
		const map = current && typeof current === "object" ? { ...current } : {};
		const taken = [];
		for (const [id, entry] of Object.entries(map)) {
			if (!isQueuedFresh(entry, now)) {
				delete map[id];
				continue;
			}
			if (await select(entry.action, id)) {
				taken.push({ id, action: entry.action });
				delete map[id];
			}
		}
		await session().set({ [QUEUED_ACTIONS_KEY]: map });
		return taken;
	});
}
