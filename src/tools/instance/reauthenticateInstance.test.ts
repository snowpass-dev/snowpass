/**
 * reauthenticate_instance: on-demand re-authentication of one instance origin.
 * The companion is the in-memory fake store, and "the user completes SSO" is a
 * capture the fake records when the browser opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@config/index.js", () => ({
	SNC_CONFIG: {
		auth: {
			companionPort: "9999"
		}
	}
}));

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

const browser = vi.hoisted(() => ({
	opened: [] as string[],
	onOpen: null as ((command: string) => void) | null
}));
vi.mock("../../auth/openBrowser.js", () => ({
	openInBrowser: vi.fn(async (url: string) => {
		browser.opened.push(url);
		browser.onOpen?.(url);
	})
}));

import { reauthenticateInstanceTool, handleReauthenticateInstance } from "./reauthenticateInstance.js";
import { RECAPTURE_WAIT_MS } from "@auth/credentialRecapture.js";
import {
	AUTH_POLL_INTERVAL_MS,
	CAPTURE_PATH,
	clearInstanceCredentialsCache,
	resolveInstanceContext
} from "@auth/instanceCredentials.js";
import {
	OBSERVED_AT,
	createFakeCredentialStore,
	type FakeCredentialStore
} from "../../../tests/helpers/fakeCredentialStore.js";

const ORIGIN = "https://acme.service-now.com";
const LOGIN_URL = `${ORIGIN}/login.do?sysparm_url=${encodeURIComponent(CAPTURE_PATH)}`;

let store: FakeCredentialStore;

function captureOnOpen(origin: string, capture = { token: "new-token", cookie: "JSESSIONID=new" }) {
	browser.onOpen = () => {
		store.captureInstance(origin, capture);
	};
}

async function run(instanceUrl: string | undefined, waitMs = AUTH_POLL_INTERVAL_MS + 100) {
	const pending = handleReauthenticateInstance({ instanceUrl });
	await vi.advanceTimersByTimeAsync(waitMs);
	const result = await pending;
	if (result.isError) return { error: result.content[0].text as string };
	return JSON.parse(result.content[0].text);
}

beforeEach(() => {
	vi.useFakeTimers();
	store = createFakeCredentialStore();
	vi.stubGlobal("fetch", store.fetchMock);
	clearInstanceCredentialsCache();
	browser.opened.length = 0;
	browser.onOpen = null;
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("reauthenticateInstanceTool", () => {
	it("targets one named instance and points at the live check and the capture page", () => {
		expect(reauthenticateInstanceTool.name).toBe("reauthenticate_instance");
		expect(reauthenticateInstanceTool.inputSchema.required).toEqual(["instanceUrl"]);
		expect(reauthenticateInstanceTool.description).toMatch(/reauthenticate/i);
		expect(reauthenticateInstanceTool.description).toMatch(/get_instance_info/);
		expect(reauthenticateInstanceTool.description).toContain(CAPTURE_PATH);
	});
});

describe("handleReauthenticateInstance", () => {
	it("re-authenticates a stored origin and makes the next action use the new credentials", async () => {
		store.captureInstance(ORIGIN, { token: "old-token", cookie: "JSESSIONID=old" });
		// Warm the action cache with the old generation.
		expect((await resolveInstanceContext(ORIGIN)).authHeaders["X-UserToken"]).toBe("old-token");
		captureOnOpen(ORIGIN);

		const payload = await run(`${ORIGIN}/`);

		expect(browser.opened).toHaveLength(1);
		expect(browser.opened[0]).toBe(LOGIN_URL);
		expect(payload).toMatchObject({
			success: true,
			instanceUrl: ORIGIN,
			status: "reauthenticated",
			credentialsChanged: null,
			lastCapturedAt: expect.any(String)
		});
		expect(payload.message).toContain("get_instance_info");
		expect((await resolveInstanceContext(ORIGIN)).authHeaders["X-UserToken"]).toBe("new-token");
	});

	it("reports an identical re-capture as unchanged and says how to get a new session", async () => {
		const capture = { token: "same-token", cookie: "JSESSIONID=same" };
		store.captureInstance(ORIGIN, capture);
		store.instances.get(ORIGIN)!.lastVerification = {
			result: "accepted",
			observedAt: OBSERVED_AT,
			statusCode: 200
		};
		captureOnOpen(ORIGIN, capture);

		const payload = await run(ORIGIN);

		expect(payload).toMatchObject({ status: "reauthenticated", credentialsChanged: false });
		expect(payload.message).toMatch(/same credentials/);
		expect(payload.message).toMatch(/log out of/);
	});

	it("reports a changed credential when the old generation had evidence", async () => {
		store.captureInstance(ORIGIN, { token: "old-token", cookie: "JSESSIONID=old" });
		store.instances.get(ORIGIN)!.lastVerification = {
			result: "accepted",
			observedAt: OBSERVED_AT,
			statusCode: 200
		};
		captureOnOpen(ORIGIN);

		const payload = await run(ORIGIN);

		expect(payload.credentialsChanged).toBe(true);
	});

	it("authenticates an origin that has no credentials yet", async () => {
		captureOnOpen(ORIGIN);

		const payload = await run(ORIGIN);

		expect(payload.status).toBe("reauthenticated");
		expect(store.instances.get(ORIGIN)?.token).toBe("new-token");
	});

	it("recovers a rejection tombstone", async () => {
		store.instances.set(ORIGIN, {
			generationId: "gen-rejected",
			token: null,
			cookie: null,
			lastVerification: { result: "rejected", observedAt: OBSERVED_AT, statusCode: 401 }
		});
		captureOnOpen(ORIGIN);

		const payload = await run(ORIGIN);

		expect(payload.status).toBe("reauthenticated");
	});

	it("reports not_observed, without failing the call, when no capture arrives", async () => {
		store.captureInstance(ORIGIN, { token: "old-token", cookie: "JSESSIONID=old" });

		const payload = await run(ORIGIN, RECAPTURE_WAIT_MS);

		expect(payload).toMatchObject({ success: false, status: "not_observed", instanceUrl: ORIGIN });
		expect(payload.message).toMatch(/within 45s/);
	});

	it("rejects a missing or invalid instanceUrl before opening anything", async () => {
		expect((await run(undefined)).error).toMatch(/Invalid instanceUrl/);
		expect((await run("not a url")).error).toMatch(/Invalid instanceUrl/);
		expect(browser.opened).toEqual([]);
	});

	it.each(["https://x$(id).com", 'https://a";id;".com', "https://a`id`.com"])(
		"never hands a shell-unsafe origin to the browser command: %s",
		async (instanceUrl) => {
			expect((await run(instanceUrl)).error).toMatch(/Invalid instanceUrl/);
			expect(browser.opened).toEqual([]);
		}
	);

	it("fails before opening a tab when the credential store cannot be read", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

		const payload = await run(ORIGIN);

		expect(payload.error).toMatch(/companion credential store/);
		expect(browser.opened).toEqual([]);
	});
});
