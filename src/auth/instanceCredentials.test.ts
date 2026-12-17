/**
 * Unit tests for instanceCredentials.ts (native browser-SSO backend).
 *
 * `browserLogin.ts` is mocked — no test launches a browser. The on-disk
 * metadata store is pointed at a per-test temp dir via SNOWPASS_STATE_DIR.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

vi.mock("@config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		auth: { type: "browser" }
	}
}));

vi.mock("@utils/index.js", () => ({
	logger: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		debug: vi.fn()
	}
}));

vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

import { captureInstanceSession } from "@auth/browserLogin.js";
import {
	resolveInstanceContext,
	peekInstanceCredentials,
	peekStoredInstanceStatus,
	listStoredInstances,
	clearInstanceCredentialsCache,
	clearCachedInstanceCredentials,
	reauthenticateRejectedInstance,
	reauthenticateInstanceInteractively,
	refreshInstanceContext,
	recordCredentialVerification
} from "@auth/instanceCredentials.js";
import { resetMetadataCache } from "@auth/localCredentialStore.js";

const mockCapture = vi.mocked(captureInstanceSession);

const ORIGIN = "https://myinstance.service-now.com";

function entry(generationId = "gen-1", origin = ORIGIN) {
	return {
		instanceUrl: origin,
		token: `token-${generationId}`,
		cookie: `JSESSIONID=abc-${generationId}`,
		generationId,
		capturedAt: new Date().toISOString()
	};
}

let stateDir: string;

beforeEach(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "snc-mcp-test-"));
	process.env.SNOWPASS_STATE_DIR = stateDir;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	mockCapture.mockReset();
});

afterEach(() => {
	delete process.env.SNOWPASS_STATE_DIR;
	resetMetadataCache();
	clearInstanceCredentialsCache();
	fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("resolveInstanceContext", () => {
	it("captures silently and builds an identity-only context", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));

		const ctx = await resolveInstanceContext(`${ORIGIN}/`);

		expect(ctx.baseUrl).toBe(ORIGIN);
		expect(ctx.credentialOrigin).toBe(ORIGIN);
		expect(ctx.generationId).toBe("gen-1");
		expect(ctx.authHeaders).toEqual({
			"X-UserToken": "token-gen-1",
			Cookie: "JSESSIONID=abc-gen-1"
		});
		// Identity only: content negotiation is the request's business.
		expect(Object.keys(ctx.authHeaders)).not.toContain("Accept");
		expect(mockCapture).toHaveBeenCalledWith(ORIGIN, { interactive: false });
	});

	it("reuses the held entry without re-capturing", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		const ctx = await resolveInstanceContext(ORIGIN);
		expect(ctx.generationId).toBe("gen-1");
		expect(mockCapture).toHaveBeenCalledTimes(1);
	});

	it("falls back to the interactive login when silent capture fails", async () => {
		mockCapture.mockResolvedValueOnce(null); // silent
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // interactive

		const ctx = await resolveInstanceContext(ORIGIN);

		expect(ctx.generationId).toBe("gen-2");
		expect(mockCapture).toHaveBeenNthCalledWith(1, ORIGIN, { interactive: false });
		expect(mockCapture).toHaveBeenNthCalledWith(2, ORIGIN, { interactive: true });
	});

	it("joins concurrent resolves into one capture flow", async () => {
		let release: (value: ReturnType<typeof entry>) => void;
		mockCapture.mockImplementationOnce(
			() => new Promise((resolve) => (release = resolve as never))
		);

		const first = resolveInstanceContext(ORIGIN);
		const second = resolveInstanceContext(ORIGIN);
		release!(entry("gen-1"));

		const [a, b] = await Promise.all([first, second]);
		expect(a.generationId).toBe("gen-1");
		expect(b.generationId).toBe("gen-1");
		expect(mockCapture).toHaveBeenCalledTimes(1);
	});

	it("surfaces a tombstone instead of silently re-capturing", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);
		await recordCredentialVerification(ORIGIN, "gen-1", 401);

		await expect(resolveInstanceContext(ORIGIN)).rejects.toThrow(/credential_tombstone/);
		expect(mockCapture).toHaveBeenCalledTimes(1);
	});

	it("rejects an invalid URL", async () => {
		await expect(resolveInstanceContext("not a url")).rejects.toThrow();
		expect(mockCapture).not.toHaveBeenCalled();
	});
});

describe("peek-only reads", () => {
	it("peekInstanceCredentials never captures", async () => {
		const peek = await peekInstanceCredentials(ORIGIN);
		expect(peek).toEqual({ instanceUrl: ORIGIN, entry: null, state: "missing" });
		expect(mockCapture).not.toHaveBeenCalled();
	});

	it("peekStoredInstanceStatus reports safe metadata only", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		const status = await peekStoredInstanceStatus(ORIGIN);
		expect(status?.instanceUrl).toBe(ORIGIN);
		expect(status?.credentialPresent).toBe(true);
		expect(status).not.toHaveProperty("token");
		expect(status).not.toHaveProperty("cookie");
		expect(status).not.toHaveProperty("generationId");
	});

	it("peekStoredInstanceStatus returns null for an unknown origin", async () => {
		expect(await peekStoredInstanceStatus("https://nowhere.service-now.com")).toBeNull();
	});

	it("a rejected origin stays listed with its rejection evidence", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);
		await recordCredentialVerification(ORIGIN, "gen-1", 401);

		const status = await peekStoredInstanceStatus(ORIGIN);
		expect(status?.credentialPresent).toBe(false);
		expect(status?.lastVerification?.result).toBe("rejected");

		const all = await listStoredInstances();
		expect(all.map((i) => i.instanceUrl)).toContain(ORIGIN);
	});
});

describe("refreshInstanceContext", () => {
	it("re-captures silently and returns the new context", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const ctx = await refreshInstanceContext(ORIGIN);

		expect(ctx?.generationId).toBe("gen-2");
		expect(mockCapture).toHaveBeenLastCalledWith(ORIGIN, { interactive: false });
	});

	it("returns null (never a window) when silent capture fails", async () => {
		mockCapture.mockResolvedValueOnce(null);
		expect(await refreshInstanceContext(ORIGIN)).toBeNull();
		// Only the silent attempt ran.
		expect(mockCapture).toHaveBeenCalledTimes(1);
		expect(mockCapture).toHaveBeenCalledWith(ORIGIN, { interactive: false });
	});
});

describe("reauthenticateRejectedInstance", () => {
	it("drops the refused entry, captures, and marks the context browser-captured", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		mockCapture.mockResolvedValueOnce(null); // silent fails
		mockCapture.mockResolvedValueOnce(entry("gen-2")); // interactive succeeds
		const ctx = await reauthenticateRejectedInstance(ORIGIN, "gen-1");

		expect(ctx.generationId).toBe("gen-2");
		expect(ctx.capturedByBrowser).toBe(true);
	});

	it("fails when the capture did not actually produce a new generation", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await expect(reauthenticateRejectedInstance(ORIGIN, "gen-1")).rejects.toThrow(
			/did not produce new credentials/
		);
	});
});

describe("reauthenticateInstanceInteractively", () => {
	it("always opens the interactive login and clears a tombstone", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);
		await recordCredentialVerification(ORIGIN, "gen-1", 401);

		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		const summary = await reauthenticateInstanceInteractively(ORIGIN);

		expect(mockCapture).toHaveBeenLastCalledWith(ORIGIN, { interactive: true });
		expect(summary.credentialPresent).toBe(true);

		// Tombstone is gone: the action path resolves again.
		const ctx = await resolveInstanceContext(ORIGIN);
		expect(ctx.generationId).toBe("gen-2");
	});
});

describe("recordCredentialVerification", () => {
	it("acceptance keeps the secret; rejection tombstones it", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		expect(await recordCredentialVerification(ORIGIN, "gen-1", 200)).toBe("recorded");
		expect((await peekInstanceCredentials(ORIGIN)).state).toBe("present");

		expect(await recordCredentialVerification(ORIGIN, "gen-1", 401)).toBe("recorded");
		expect((await peekInstanceCredentials(ORIGIN)).state).toBe("tombstone");
	});

	it("a superseded generation's rejection is ignored", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-2"));
		await resolveInstanceContext(ORIGIN);

		expect(await recordCredentialVerification(ORIGIN, "gen-1", 401)).toBe("superseded");
		expect((await peekInstanceCredentials(ORIGIN)).state).toBe("present");
	});

	it("rejecting an unknown origin throws (nothing to invalidate)", async () => {
		await expect(
			recordCredentialVerification("https://unknown.service-now.com", "gen-9", 401)
		).rejects.toThrow();
	});
});

describe("cache clearing", () => {
	it("clearCachedInstanceCredentials forces the next resolve to capture", async () => {
		mockCapture.mockResolvedValueOnce(entry("gen-1"));
		await resolveInstanceContext(ORIGIN);

		clearCachedInstanceCredentials(ORIGIN);
		mockCapture.mockResolvedValueOnce(entry("gen-2"));

		const ctx = await resolveInstanceContext(ORIGIN);
		expect(ctx.generationId).toBe("gen-2");
	});
});
