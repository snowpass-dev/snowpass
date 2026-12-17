/**
 * The schema-v3 credential-store contract, and a fake credential server driven
 * entirely by it.
 *
 * Responses are built from `src/auth/contracts/credential-store-v3.json`
 * rather than restated in each test, so a change to the contract that the
 * client has not absorbed shows up as a failing assertion instead of silently
 * diverging.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import { withCompanionProtocol } from "./companionProtocol.js";

/** The contract file, relative to this repository root. */
export const CONTRACT_PATH = resolve(process.cwd(), "src/auth/contracts/credential-store-v3.json");

/** The raw bytes of the contract file. */
export function readContractBytes(): Buffer {
	return readFileSync(CONTRACT_PATH);
}

// ── Fixture shape ─────────────────────────────────────────────────────────────
//
// Only the parts the suites assert on are typed; the fixture is the source of
// truth, so widening it here is a deliberate act rather than a default.

export interface FixtureResponseSpec {
	description?: string;
	fields?: string[];
	itemFields?: string[];
	/** Item fields present only when requested with `?include=`. */
	optionalItemFields?: string[];
	errorFields?: string[];
	forbiddenFields?: string[];
	example?: Record<string, unknown>;
	/** What `sealed` in the example opens to. */
	sealedPlaintextExample?: Record<string, unknown>;
}

export interface FixtureOperation {
	method?: string | string[];
	path?: string;
	appliesTo?: string[];
	status?: string;
	query?: Record<string, { values?: string[]; description?: string }>;
	request?: {
		description?: string;
		fields?: string[];
		forbiddenRequestFields?: string[];
		example?: Record<string, unknown>;
	};
	responses?: Record<string, FixtureResponseSpec>;
}

export interface ContractFixture {
	contractVersion: number;
	schemaVersion: number;
	description: string;
	owner: string;
	consumers: string[];
	storeDocument: {
		example: Record<string, unknown>;
		requiredTopLevelFields: string[];
		optionalTopLevelFields: string[];
		entryRequiredFields: string[];
		entryOptionalFields: string[];
		verificationFields: string[];
		verificationResults: string[];
		forbiddenTopLevelFields: string[];
		notes: string[];
	};
	operations: Record<string, FixtureOperation> & {
		bulkStatus: FixtureOperation;
		secretRead: FixtureOperation;
		credentialWrite: FixtureOperation;
		verification: FixtureOperation;
		staleUpdate: FixtureOperation;
		structuredError: {
			description: string;
			fields: string[];
			errorFields: string[];
			errorCodes: Record<string, number>;
		};
	};
}

/** Parse the contract fixture. */
export function loadContractFixture(): ContractFixture {
	return JSON.parse(readContractBytes().toString("utf8")) as ContractFixture;
}

export interface RecordedRequest {
	method: string;
	url: string;
	/** Parsed JSON body, or null for a request without one. */
	body: unknown;
	/** The raw `fetch` init, for assertions about timeouts and headers. */
	init: RequestInit | undefined;
}

export interface StubResponse {
	status: number;
	body: unknown;
	/** When set, the body is served as text instead of JSON (incompatible servers). */
	asText?: string;
}

/** A response shaped exactly like the contract's success/error examples. */
export function jsonResponse(body: unknown, status = 200): StubResponse {
	return { status, body };
}

/**
 * The answer a server without the origin-keyed routes gives: Express's default
 * 404 handler, with no structured error envelope at all.
 */
export function legacyRouteMissingResponse(): StubResponse {
	return {
		status: 404,
		body: null,
		asText: "<!DOCTYPE html><html><body><pre>Cannot GET /mcp/credentials/instance</pre></body></html>"
	};
}

export interface FetchRecorder {
	fetchMock: ReturnType<typeof vi.fn>;
	requests: RecordedRequest[];
	/** Answer the next request with this response. Consumed in order. */
	enqueue(response: StubResponse): void;
	/** Answer by inspecting the request. Takes precedence over the queue. */
	respondWith(responder: (request: RecordedRequest) => StubResponse): void;
	urls(): string[];
	reset(): void;
}

function toFetchResponse(stub: StubResponse): Response {
	const statusText = stub.status === 200 ? "OK" : stub.status === 404 ? "Not Found" : "Error";
	if (stub.asText !== undefined) {
		return new Response(stub.asText, { status: stub.status, statusText });
	}
	return new Response(JSON.stringify(stub.body), {
		status: stub.status,
		statusText,
		headers: { "Content-Type": "application/json" }
	});
}

/**
 * A `fetch` stub that records every call and answers from a queue (or a
 * responder). Loopback URLs only: any other host throws, so a test can never
 * accidentally let a credential client reach a real ServiceNow. It speaks the
 * companion authentication protocol (see companionProtocol.ts): answers are
 * proven and secret reads sealed, so stubs are written in plaintext.
 */
export function createFetchRecorder(): FetchRecorder {
	const requests: RecordedRequest[] = [];
	const queue: StubResponse[] = [];
	let responder: ((request: RecordedRequest) => StubResponse) | null = null;

	const fetchMock = vi.fn(withCompanionProtocol(async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
			throw new Error(`Unexpected non-loopback credential request: ${url}`);
		}
		let body: unknown = null;
		if (typeof init?.body === "string") {
			try {
				body = JSON.parse(init.body);
			} catch {
				body = init.body;
			}
		}
		const record: RecordedRequest = {
			method: init?.method ?? "GET",
			url,
			body,
			init
		};
		requests.push(record);

		const stub = responder ? responder(record) : queue.shift();
		if (!stub) {
			throw new Error(`No fixture response queued for ${record.method} ${url}`);
		}
		return toFetchResponse(stub);
	}));

	return {
		fetchMock,
		requests,
		enqueue: (response) => queue.push(response),
		respondWith: (next) => {
			responder = next;
		},
		urls: () => requests.map((request) => request.url),
		reset: () => {
			requests.length = 0;
			queue.length = 0;
			responder = null;
			fetchMock.mockClear();
		}
	};
}

// ── Fixture-derived payloads ─────────────────────────────────────────────────

export const fixture: ContractFixture = loadContractFixture();

/** The frozen bulk-status 200 example. */
export function bulkExample(): Record<string, unknown> {
	return structuredClone(fixture.operations.bulkStatus.responses!["200"].example!);
}

/**
 * The frozen secret-read 200 example with `sealed` replaced by the plaintext it
 * opens to (`token`, `cookie`), as a stub answers it: the protocol-speaking
 * fetch stub seals them for the request's nonce.
 */
export function secretReadExample(): Record<string, unknown> {
	const spec = fixture.operations.secretRead.responses!["200"];
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(structuredClone(spec.example!))) {
		if (key === "sealed") Object.assign(out, structuredClone(spec.sealedPlaintextExample!));
		else out[key] = value;
	}
	return out;
}

/** The frozen verification-write 200 example. */
export function verificationExample(): Record<string, unknown> {
	return structuredClone(fixture.operations.verification.responses!["200"].example!);
}

/** The frozen credential-write 200 example (the companion's own response). */
export function credentialWriteExample(): Record<string, unknown> {
	return structuredClone(fixture.operations.credentialWrite.responses!["200"].example!);
}

/**
 * The frozen structured error for a code, as the local server answers it. The
 * status is taken from the contract's own code table rather than hardcoded, so a
 * status change in the fixture cannot pass unnoticed here.
 */
export function structuredErrorFor(
	code: keyof ContractFixture["operations"]["structuredError"]["errorCodes"]
): StubResponse {
	const expected = fixture.operations.structuredError.errorCodes[code];
	return jsonResponse(
		{
			success: false,
			error: { code, message: `Frozen fixture error for ${code}.` }
		},
		expected
	);
}
