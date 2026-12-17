/**
 * Capture detection behind reauthenticate_instance: the pure before/after
 * comparison, and the metadata-only poll against the in-memory fake store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";

vi.mock("@config/index.js", () => ({
	SNC_CONFIG: {
		auth: {
			companionPort: "9999"
		}
	}
}));

vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));

import {
	awaitRecapture,
	captureObserved,
	credentialsChanged,
	type CaptureSnapshot
} from "@auth/credentialRecapture.js";
import { listStoredInstances } from "@auth/credentialStoreClient.js";
import {
	createFakeCredentialStore,
	type FakeCredentialStore
} from "../../tests/helpers/fakeCredentialStore.js";

const ORIGIN = "https://acme.service-now.com";
const OTHER_ORIGIN = "https://other.service-now.com";
const ACCEPTED = { result: "accepted" as const, observedAt: "2026-09-26T10:00:00.000Z", statusCode: 200 };
const REJECTED = { result: "rejected" as const, observedAt: "2026-09-26T10:00:00.000Z", statusCode: 401 };

function snapshot(overrides: Partial<CaptureSnapshot> = {}): CaptureSnapshot {
	return {
		instanceUrl: ORIGIN,
		credentialPresent: true,
		lastVerification: null,
		lastCapturedAt: null,
		...overrides
	};
}

describe("captureObserved", () => {
	it("sees a capture when lastCapturedAt moves forward, even with the same generation", () => {
		const before = snapshot({ lastVerification: ACCEPTED, lastCapturedAt: "2026-09-26T10:00:00.000Z" });
		const after = snapshot({ lastVerification: ACCEPTED, lastCapturedAt: "2026-09-26T10:05:00.000Z" });
		expect(captureObserved(before, after)).toBe(true);
		expect(captureObserved(before, before)).toBe(false);
	});

	it("sees a capture when the entry first gets a capture time", () => {
		expect(captureObserved(snapshot(), snapshot({ lastCapturedAt: "2026-09-26T10:05:00.000Z" }))).toBe(
			true
		);
	});

	it("sees a new entry, and a tombstone that regained credentials", () => {
		expect(captureObserved(null, snapshot())).toBe(true);
		expect(
			captureObserved(snapshot({ credentialPresent: false, lastVerification: REJECTED }), snapshot())
		).toBe(true);
	});

	it("sees a new generation by its evidence resetting, without capture times", () => {
		expect(captureObserved(snapshot({ lastVerification: ACCEPTED }), snapshot())).toBe(true);
	});

	it("does not guess when nothing it can observe changed", () => {
		expect(captureObserved(snapshot(), snapshot())).toBe(false);
		expect(
			captureObserved(snapshot({ lastVerification: ACCEPTED }), snapshot({ lastVerification: ACCEPTED }))
		).toBe(false);
	});

	it("never counts a missing or credential-less entry as a capture", () => {
		expect(captureObserved(null, null)).toBe(false);
		expect(captureObserved(null, snapshot({ credentialPresent: false, lastVerification: REJECTED }))).toBe(
			false
		);
	});
});

describe("credentialsChanged", () => {
	it("is true for a new entry, a recovered tombstone, or reset evidence", () => {
		expect(credentialsChanged(null, snapshot())).toBe(true);
		expect(
			credentialsChanged(snapshot({ credentialPresent: false, lastVerification: REJECTED }), snapshot())
		).toBe(true);
		expect(credentialsChanged(snapshot({ lastVerification: ACCEPTED }), snapshot())).toBe(true);
	});

	it("is false when the evidence was kept, as only a same-generation re-capture does", () => {
		expect(
			credentialsChanged(snapshot({ lastVerification: ACCEPTED }), snapshot({ lastVerification: { ...ACCEPTED } }))
		).toBe(false);
	});

	it("is null when the metadata cannot tell", () => {
		expect(credentialsChanged(snapshot(), snapshot())).toBeNull();
		expect(
			credentialsChanged(
				snapshot({ lastVerification: ACCEPTED }),
				snapshot({ lastVerification: { ...ACCEPTED, observedAt: "2026-09-26T10:01:00.000Z" } })
			)
		).toBeNull();
	});
});

describe("awaitRecapture", () => {
	let store: FakeCredentialStore;

	beforeEach(() => {
		store = createFakeCredentialStore();
		vi.stubGlobal("fetch", withCompanionProtocol(store.fetchMock));
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("resolves once every target shows a capture, reading metadata only", async () => {
		store.captureInstance(ORIGIN, { token: "t", cookie: "c" });
		store.captureInstance(OTHER_ORIGIN, { token: "b", cookie: "c" });
		const before = await listStoredInstances();

		// An identical re-capture: same generation, only the capture time moves.
		setTimeout(() => {
			store.captureInstance(ORIGIN, { token: "t", cookie: "c" });
			store.captureInstance(OTHER_ORIGIN, { token: "b", cookie: "c" });
		}, 5);

		const outcomes = await awaitRecapture(
			[{ instanceUrl: ORIGIN }, { instanceUrl: OTHER_ORIGIN }],
			before,
			{ pollIntervalMs: 10, waitTimeoutMs: 1000 }
		);

		expect(outcomes.map((outcome) => outcome.captured)).toEqual([true, true]);
		expect(outcomes[1].entry?.instanceUrl).toBe(OTHER_ORIGIN);
		expect(store.calls.every((call) => call.startsWith("GET /mcp/credentials/instances"))).toBe(true);
	});

	it("reports not captured when the wait runs out", async () => {
		store.captureInstance(ORIGIN, { token: "t", cookie: "c" });
		const before = await listStoredInstances();

		const [outcome] = await awaitRecapture([{ instanceUrl: ORIGIN }], before, {
			pollIntervalMs: 10,
			waitTimeoutMs: 50
		});

		expect(outcome.captured).toBe(false);
		expect(outcome.entry?.credentialPresent).toBe(true);
	});

	it("rethrows the store error when no poll ever succeeded", async () => {
		const before = await listStoredInstances();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

		await expect(
			awaitRecapture([{ instanceUrl: ORIGIN }], before, {
				pollIntervalMs: 10,
				waitTimeoutMs: 50
			})
		).rejects.toThrow(/companion credential store/);
	});
});
