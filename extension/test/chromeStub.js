import { vi } from "vitest";

function storageArea() {
	let data = {};
	return {
		_data: () => data,
		get: vi.fn(async (keys) => {
			if (keys === null || keys === undefined) return structuredClone(data);
			const list = Array.isArray(keys) ? keys : [keys];
			const out = {};
			for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
			return out;
		}),
		set: vi.fn(async (items) => {
			data = { ...data, ...structuredClone(items) };
		}),
		remove: vi.fn(async (keys) => {
			for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
		})
	};
}

function event() {
	const listeners = [];
	return { addListener: vi.fn((fn) => listeners.push(fn)), listeners };
}

/**
 * A minimal chrome.* stub. `granted` is the set of match patterns the
 * extension holds; the built-in service-now pattern is matched by suffix.
 */
export function installChromeStub({ granted = [], tabs = {} } = {}) {
	const grants = new Set(granted);
	const tabMap = new Map(
		Object.entries(tabs).map(([id, t]) => [Number(id), { id: Number(id), ...t }])
	);
	let nextTabId = 100;
	const covers = (pattern) =>
		grants.has(pattern) || /^https:\/\/[^/]+\.service-now\.com\/\*$/.test(pattern);

	const chrome = {
		runtime: {
			id: "test-extension-id",
			onMessage: event(),
			onInstalled: event(),
			onStartup: event()
		},
		storage: { local: storageArea(), session: storageArea() },
		tabs: {
			get: vi.fn(async (id) => {
				if (!tabMap.has(id)) throw new Error("No tab with id");
				return { ...tabMap.get(id) };
			}),
			create: vi.fn(async ({ url, active }) => {
				const tab = { id: nextTabId++, url, active, status: "loading" };
				tabMap.set(tab.id, tab);
				return { ...tab };
			}),
			remove: vi.fn(async (id) => {
				tabMap.delete(id);
			}),
			query: vi.fn(async () => []),
			onUpdated: event(),
			onRemoved: event(),
			onReplaced: event(),
			_map: tabMap
		},
		scripting: { executeScript: vi.fn(async () => [{ frameId: 0, result: null }]) },
		cookies: { getAll: vi.fn(async () => []) },
		permissions: {
			contains: vi.fn(async ({ origins }) => origins.every(covers)),
			request: vi.fn(async ({ origins }) => {
				origins.forEach((o) => grants.add(o));
				return true;
			}),
			remove: vi.fn(async ({ origins }) => {
				origins.forEach((o) => grants.delete(o));
				return true;
			}),
			onAdded: event(),
			_grants: grants
		},
		action: {
			setBadgeText: vi.fn(async () => {}),
			setBadgeBackgroundColor: vi.fn(async () => {}),
			setTitle: vi.fn(async () => {})
		}
	};
	globalThis.chrome = chrome;
	return chrome;
}

/** A fetch Response-like object. */
export function jsonResponse(status, body) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => {
			if (body === undefined) throw new SyntaxError("no body");
			return structuredClone(body);
		}
	};
}
