/**
 * An in-memory stand-in for the companion's schema-v3 credential server:
 * origin-keyed `instances[<origin>]` entries.
 *
 * It reproduces the transitions the MCP depends on — identical captures keep
 * their generation, changed captures mint a new one, a 401 verification clears
 * both secrets and leaves a rejection tombstone, verification is conditional on
 * the current generation (409 otherwise), every capture moves the entry's
 * `lastCapturedAt` (null for entries seeded directly) and `userName` — and answers
 * with the exact field sets of the contract, so the strict client parsers
 * accept it. Entries seeded directly into the map have no capture time. Tests
 * can then assert the state the store ended up in instead of a queue of canned
 * responses.
 */
import { vi } from "vitest";
import { withCompanionProtocol } from "./companionProtocol.js";

export interface Verification {
	result: "accepted" | "rejected";
	observedAt: string;
	statusCode: number;
}

export interface Entry {
	generationId: string;
	token: string | null;
	cookie: string | null;
	lastVerification: Verification | null;
}

export interface Capture {
	token: string;
	cookie: string;
}

export interface RecordedVerification {
	instanceUrl: string;
	generationId: string;
	statusCode: number;
}

export const OBSERVED_AT = "2026-09-26T12:00:00.000Z";

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		statusText: status === 200 ? "OK" : "Error",
		headers: { "Content-Type": "application/json" }
	});
}

function structured(code: string, status: number): Response {
	return json({ success: false, error: { code, message: `fake ${code}` } }, status);
}

export function createFakeCredentialStore(port = 9999) {
	const instances = new Map<string, Entry>();
	const calls: string[] = [];
	const verifications: RecordedVerification[] = [];
	let minted = 0;
	// Capture times live apart from the entries so secret reads (which spread
	// an entry) never carry them. Keyed by origin.
	const capturedAt = new Map<string, string>();
	const userNames = new Map<string, string>();
	let captures = 0;
	function stampCapture(origin: string): void {
		captures += 1;
		capturedAt.set(origin, new Date(Date.parse(OBSERVED_AT) + captures * 1000).toISOString());
	}

	/** Called on every bulk read, with the 1-based read count. */
	let onBulkRead: ((read: number) => void) | null = null;
	let bulkReads = 0;
	/** Every verification write fails, as an unreachable store would. */
	let verificationFailure: Error | null = null;

	function mint(): string {
		minted += 1;
		return `gen-${minted}`;
	}

	function captureInstance(origin: string, capture: Capture): string {
		stampCapture(origin);
		const current = instances.get(origin);
		if (current && current.token === capture.token && current.cookie === capture.cookie) {
			return current.generationId;
		}
		const generationId = mint();
		instances.set(origin, { generationId, ...capture, lastVerification: null });
		return generationId;
	}

	const present = (entry: Entry) => !!(entry.token || entry.cookie);

	function verify(entry: Entry | undefined, generationId: string, statusCode: number) {
		if (!entry) return structured("not_found", 404);
		if (entry.generationId !== generationId) return structured("stale_generation", 409);
		// Accepted evidence for an already-rejected generation is a no-op too.
		if (statusCode !== 401 && !present(entry)) return structured("stale_generation", 409);
		if (statusCode === 401) {
			entry.token = null;
			entry.cookie = null;
			entry.lastVerification = { result: "rejected", observedAt: OBSERVED_AT, statusCode };
		} else {
			entry.lastVerification = { result: "accepted", observedAt: OBSERVED_AT, statusCode };
		}
		return null;
	}

	const base = `http://127.0.0.1:${port}`;

	// Speaks the authentication protocol (signature check, proofs, sealed secrets).
	const fetchMock = vi.fn(withCompanionProtocol(async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		calls.push(`${method} ${url.replace(base, "")}`);
		if (!url.startsWith(base)) {
			throw new Error(`Unexpected credential request: ${url}`);
		}
		const path = url.slice(base.length);
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;

		if (path.split("?")[0] === "/mcp/credentials/instances") {
			bulkReads += 1;
			onBulkRead?.(bulkReads);
			return json({
				success: true,
				schemaVersion: 3,
				serverTime: OBSERVED_AT,
				instances: [...instances.entries()]
					.sort(([a], [b]) => a.localeCompare(b))
					.map(([instanceUrl, entry]) => ({
						instanceUrl,
						credentialPresent: present(entry),
						lastVerification: entry.lastVerification,
						lastCapturedAt: capturedAt.get(instanceUrl) ?? null,
						userName: userNames.get(instanceUrl) ?? null
					}))
			});
		}

		if (path === "/mcp/credentials/instance/verification") {
			if (verificationFailure) throw verificationFailure;
			verifications.push({
				instanceUrl: body.instanceUrl,
				generationId: body.generationId,
				statusCode: body.statusCode
			});
			const entry = instances.get(body.instanceUrl);
			const failure = verify(entry, body.generationId, body.statusCode);
			if (failure) return failure;
			return json({
				success: true,
				schemaVersion: 3,
				instanceUrl: body.instanceUrl,
				generationId: entry!.generationId,
				lastVerification: entry!.lastVerification
			});
		}

		if (path === "/health") {
			return json({ service: "servicenow-mcp-companion", version: "1.0.0", contractVersion: 3, managedBy: "spawn" });
		}

		if (path.startsWith("/mcp/credentials/instance?instanceUrl=")) {
			const origin = decodeURIComponent(path.split("=")[1]);
			const entry = instances.get(origin);
			if (!entry) return structured("not_found", 404);
			return json({ success: true, schemaVersion: 3, instanceUrl: origin, ...entry });
		}

		throw new Error(`Unexpected credential route: ${method} ${path}`);
	}));

	return {
		fetchMock,
		instances,
		calls,
		verifications,
		captureInstance,
		userNames,
		/** Run `hook` on every bulk read (e.g. to simulate a capture mid-poll). */
		onBulkRead(hook: ((read: number) => void) | null) {
			onBulkRead = hook;
		},
		failVerifications(error: Error | null) {
			verificationFailure = error;
		}
	};
}

export type FakeCredentialStore = ReturnType<typeof createFakeCredentialStore>;
