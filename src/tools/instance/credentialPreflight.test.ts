/**
 * Pure classification of the schema-v2 bulk status report into the four
 * credential states the named-instance tools act on. No I/O here: the store
 * read itself is covered at the tool and credential-service seams.
 */
import { describe, it, expect } from "vitest";
import {
	canContactInstance,
	classifyCredentialStatus,
	credentialRecoveryHint,
	publicCredentialStatus
} from "./credentialPreflight.js";
import type { StoredInstanceSummary } from "@auth/instanceCredentials.js";

const ORIGIN = "https://acme.service-now.com";

function report(overrides: Partial<StoredInstanceSummary> = {}): StoredInstanceSummary {
	return {
		instanceUrl: ORIGIN,
		credentialPresent: true,
		lastCapturedAt: null,
		lastVerification: null,
		...overrides
	};
}

const REJECTED = { result: "rejected", at: "2026-09-25T09:00:00.000Z", statusCode: 401 } as const;
const ACCEPTED = { result: "accepted", at: "2026-09-25T11:00:00.000Z", statusCode: 200 } as const;

describe("classifyCredentialStatus", () => {
	it("treats an origin absent from the store as never authenticated", () => {
		expect(classifyCredentialStatus(null)).toEqual({ state: "missing_origin", status: null });
	});

	it("keeps a rejection tombstone distinct from a never-authenticated origin", () => {
		const preflight = classifyCredentialStatus(
			report({ credentialPresent: false, lastVerification: REJECTED })
		);

		expect(preflight.state).toBe("rejected");
		expect(canContactInstance(preflight)).toBe(false);
	});

	it("treats a present generation with no observation as unverified, not invalid", () => {
		const preflight = classifyCredentialStatus(report());

		expect(preflight.state).toBe("unverified");
		expect(canContactInstance(preflight)).toBe(true);
	});

	it("treats a present generation with accepted evidence as verified", () => {
		const preflight = classifyCredentialStatus(report({ lastVerification: ACCEPTED }));

		expect(preflight.state).toBe("verified");
		expect(canContactInstance(preflight)).toBe(true);
	});

	it("never lets a missing origin be contacted", () => {
		expect(canContactInstance(classifyCredentialStatus(null))).toBe(false);
	});
});

describe("publicCredentialStatus", () => {
	it("reports absence for an origin the store does not hold", () => {
		expect(publicCredentialStatus(classifyCredentialStatus(null))).toEqual({
			credentialPresent: false,
			lastVerification: null
		});
	});

	it("passes the rejection evidence through for a tombstone", () => {
		expect(
			publicCredentialStatus(
				classifyCredentialStatus(report({ credentialPresent: false, lastVerification: REJECTED }))
			)
		).toEqual({ credentialPresent: false, lastVerification: REJECTED });
	});

	it("reports presence with no evidence for an unverified generation", () => {
		expect(publicCredentialStatus(classifyCredentialStatus(report()))).toEqual({
			credentialPresent: true,
			lastVerification: null
		});
	});

	it("carries exactly the two safe fields — never a secret or a generation ID", () => {
		const status = publicCredentialStatus(
			classifyCredentialStatus(report({ lastVerification: ACCEPTED }))
		);

		expect(Object.keys(status)).toEqual(["credentialPresent", "lastVerification"]);
		expect(JSON.stringify(status)).not.toMatch(
			/\bauthenticated\b|\bauthenticatedOn\b|\bsource\b|\btoken\b|\bcookie\b|generationId|refreshTime/
		);
	});
});

describe("credentialRecoveryHint", () => {
	it("has no hint for a generation the tool can act with", () => {
		expect(credentialRecoveryHint(ORIGIN, classifyCredentialStatus(report()))).toBeNull();
		expect(
			credentialRecoveryHint(ORIGIN, classifyCredentialStatus(report({ lastVerification: ACCEPTED })))
		).toBeNull();
	});

	it("tells a never-authenticated origin to authenticate, and promises no browser", () => {
		const hint = credentialRecoveryHint(ORIGIN, classifyCredentialStatus(null));

		expect(hint).toMatch(/no credentials are stored/i);
		expect(hint).toMatch(/no browser was opened/i);
		expect(hint).toMatch(/not contacted/i);
		expect(hint).toMatch(/authenticate first/i);
	});

	it("tells a rejected origin what was observed and stays distinct from the missing case", () => {
		const hint = credentialRecoveryHint(
			ORIGIN,
			classifyCredentialStatus(report({ credentialPresent: false, lastVerification: REJECTED }))
		);

		expect(hint).toMatch(/rejected/i);
		expect(hint).toMatch(/2026-09-25T09:00:00\.000Z/);
		expect(hint).toMatch(/401/);
		expect(hint).toMatch(/list_instances/);
		expect(hint).toMatch(/no browser was opened/i);
		expect(hint).not.toMatch(/no credentials are stored/i);
	});
});
