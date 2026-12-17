import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withCompanionProtocol } from "../../../tests/helpers/companionProtocol.js";
import { CAPTURE_PATH } from "@auth/capturePath.js";
import {
	COMPANION_DOWN_HINT,
	EMPTY_STORE_HINT,
	listInstancesTool,
	handleListInstances,
	sortInstanceStatuses,
	type InstanceStatusReport
} from "./list_instances.js";

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

vi.mock("@config/index.js", () => ({
	SNC_CONFIG: {
		auth: {
			companionPort: "9999"
		}
	}
}));

// Peek-only guarantee: the browser auth flow must never trigger here.
vi.mock("../../auth/openBrowser.js", () => ({ openInBrowser: vi.fn(async () => undefined) }));

import { openInBrowser } from "../../auth/openBrowser.js";

const mockExec = vi.mocked(openInBrowser);
const mockFetch = vi.fn();
const BULK_URL = "http://127.0.0.1:9999/mcp/credentials/instances";
const SERVER_TIME = "2026-09-25T12:00:00.000Z";

function response(status: number, body?: unknown) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : status === 404 ? "Not Found" : "Error",
		json: async () => body
	} as Response;
}

function bulkEnvelope(instances: unknown[]) {
	return {
		success: true,
		schemaVersion: 3,
		serverTime: SERVER_TIME,
		instances
	};
}

function mockBulkResponse(result: Response | Promise<Response>) {
	mockFetch.mockImplementation(async (input: string | URL) => {
		if (String(input) !== BULK_URL) {
			throw new Error(`Unexpected non-loopback request: ${String(input)}`);
		}
		return result;
	});
}

function parse(data: { content: { text: string }[] }) {
	return JSON.parse(data.content[0].text);
}

function accepted(observedAt: string, statusCode = 200) {
	return { result: "accepted", observedAt, statusCode };
}

function rejected(observedAt: string, statusCode = 401) {
	return { result: "rejected", observedAt, statusCode };
}

describe("listInstancesTool", () => {
	it("advertises the schema-v3 peek-only contract", () => {
		expect(listInstancesTool.name).toBe("list_instances");
		expect(listInstancesTool.title).toBe("List ServiceNow Instances");
		expect(listInstancesTool.inputSchema.required).toEqual([]);
		expect(Object.keys(listInstancesTool.inputSchema.properties ?? {})).toEqual(["instanceUrl"]);
		expect(listInstancesTool.description).toMatch(/credentialPresent/);
		expect(listInstancesTool.description).toMatch(/lastVerification/);
		expect(listInstancesTool.description).toMatch(/peek-only/i);
		expect(listInstancesTool.description).toMatch(/never.*browser.*never.*instance/i);
		expect(listInstancesTool.description).not.toMatch(/authenticatedOn|\bsource\b/);
	});

	it("names the capture page and the re-authentication tool", () => {
		expect(listInstancesTool.description).toContain(CAPTURE_PATH);
		expect(listInstancesTool.description).toMatch(/reauthenticate_instance/);
	});
});

describe("handleListInstances", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", withCompanionProtocol(mockFetch));
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("uses one bulk request and returns the exact public shape in recovery-first order", async () => {
		mockBulkResponse(
			response(
				200,
				bulkEnvelope([
					{
						instanceUrl: "https://verified-new.service-now.com",
						credentialPresent: true,
						lastVerification: accepted("2026-09-25T11:00:00.000Z")
					},
					{
						instanceUrl: "https://verified-old.service-now.com",
						credentialPresent: true,
						lastVerification: accepted("2026-09-25T10:00:00.000Z", 204)
					},
					{
						instanceUrl: "https://unverified-b.service-now.com",
						credentialPresent: true,
						lastVerification: null
					},
					{
						instanceUrl: "https://unverified-a.service-now.com",
						credentialPresent: true,
						lastVerification: null
					},
					{
						instanceUrl: "https://tombstone.service-now.com",
						credentialPresent: false,
						lastVerification: rejected("2026-09-25T09:00:00.000Z")
					},
					{
						instanceUrl: "https://missing-z.service-now.com",
						credentialPresent: false,
						lastVerification: null
					},
					{
						instanceUrl: "https://missing-a.service-now.com",
						credentialPresent: false,
						lastVerification: null
					}
				])
			)
		);

		const result = await handleListInstances({});
		const payload = parse(result);

		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockFetch).toHaveBeenCalledWith(BULK_URL, expect.objectContaining({ signal: expect.any(AbortSignal) }));
		expect(mockExec).not.toHaveBeenCalled();
		expect(payload.instances.map((item: InstanceStatusReport) => item.instanceUrl)).toEqual([
			"https://tombstone.service-now.com",
			"https://missing-a.service-now.com",
			"https://missing-z.service-now.com",
			"https://unverified-a.service-now.com",
			"https://unverified-b.service-now.com",
			"https://verified-new.service-now.com",
			"https://verified-old.service-now.com"
		]);
		for (const item of payload.instances) {
			expect(Object.keys(item)).toEqual([
				"instanceUrl",
				"credentialPresent",
				"lastVerification",
				"lastCapturedAt",
				"userName"
			]);
		}
		expect(JSON.stringify(payload)).not.toMatch(
			/\bauthenticated\b|\bauthenticatedOn\b|\bsource\b|\btoken\b|\bcookie\b|generationId|refreshTime/
		);
	});

	it("filters from the same single bulk request and never fans out", async () => {
		mockBulkResponse(
			response(
				200,
				bulkEnvelope([
					{
						instanceUrl: "https://a.service-now.com",
						credentialPresent: true,
						lastVerification: null
					},
					{
						instanceUrl: "https://b.service-now.com",
						credentialPresent: false,
						lastVerification: rejected("2026-09-25T09:00:00.000Z")
					}
				])
			)
		);

		const result = await handleListInstances({ instanceUrl: "https://b.service-now.com/" });
		const { instances } = parse(result);

		expect(instances).toEqual([
			{
				instanceUrl: "https://b.service-now.com",
				credentialPresent: false,
				lastVerification: rejected("2026-09-25T09:00:00.000Z"),
				lastCapturedAt: null,
				userName: null
			}
		]);
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(String(mockFetch.mock.calls[0][0])).toBe(BULK_URL);
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("returns an empty result for an unknown filtered origin", async () => {
		mockBulkResponse(response(200, bulkEnvelope([])));

		const result = await handleListInstances({ instanceUrl: "https://unknown.service-now.com" });

		// The store holds nothing at all, so the empty-store hint comes with it.
		expect(parse(result)).toEqual({ instances: [], hint: EMPTY_STORE_HINT });
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("returns an empty list for an empty store without synthesizing configured instances", async () => {
		mockBulkResponse(response(200, bulkEnvelope([])));

		const result = await handleListInstances({});

		expect(parse(result)).toEqual({ instances: [], hint: EMPTY_STORE_HINT });
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("keeps rejected tombstones visible without exposing secrets or generation IDs", async () => {
		mockBulkResponse(
			response(
				200,
				bulkEnvelope([
					{
						instanceUrl: "https://rejected.service-now.com",
						credentialPresent: false,
						lastVerification: rejected("2026-09-25T08:30:00.000Z")
					}
				])
			)
		);

		const payload = parse(await handleListInstances({}));

		expect(payload.instances).toEqual([
			{
				instanceUrl: "https://rejected.service-now.com",
				credentialPresent: false,
				lastVerification: {
					result: "rejected",
					observedAt: "2026-09-25T08:30:00.000Z",
					statusCode: 401
				},
				lastCapturedAt: null,
				userName: null
			}
		]);
	});

	it("rejects a malformed instanceUrl before making any request", async () => {
		const result = await handleListInstances({ instanceUrl: "dev12345" });

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Invalid instanceUrl");
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("returns an explicit actionable error when the local server is unreachable", async () => {
		mockBulkResponse(Promise.reject(new Error("ECONNREFUSED")));

		const result = await handleListInstances({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(/companion credential store/i);
		expect(result.content[0].text).toMatch(/running/i);
		expect(result.content[0].text).toContain("ECONNREFUSED");
		expect(result.content[0].text).toContain(COMPANION_DOWN_HINT);
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("returns an explicit upgrade error for the retired/old bulk contract", async () => {
		mockBulkResponse(response(404, { success: false, error: { code: "not_found", message: "missing" } }));

		const result = await handleListInstances({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(/upgrade/i);
		expect(result.content[0].text).toMatch(/companion/i);
		expect(result.content[0].text).toMatch(/servicenow-mcp/i);
	});

	it("returns an explicit upgrade error for an unsupported schema version", async () => {
		mockBulkResponse(
			response(503, {
				success: false,
				error: {
					code: "unsupported_schema",
					message: "Unsupported credential store",
					storeSchemaVersion: 4
				}
			})
		);

		const result = await handleListInstances({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(/schema version 4/i);
		expect(result.content[0].text).toMatch(/upgrade/i);
		expect(result.content[0].text).toMatch(/companion/i);
		expect(result.content[0].text).toMatch(/servicenow-mcp/i);
	});

	it("returns an explicit malformed-response error when JSON cannot be parsed", async () => {
		mockBulkResponse({
			...response(200),
			json: async () => {
				throw new SyntaxError("Unexpected token must-not-leak");
			}
		} as Response);

		const result = await handleListInstances({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(/malformed.*schema-v3.*response/i);
		expect(result.content[0].text).not.toContain("must-not-leak");
	});

	interface InvalidCase {
		name: string;
		body: unknown;
		error?: RegExp;
	}

	const invalidCases: InvalidCase[] = [
		{
			name: "missing schema version",
			body: { success: true, serverTime: SERVER_TIME, instances: [] },
			error: /upgrade/i
		},
		{
			name: "unsupported schema version in a 200 response",
			body: { ...bulkEnvelope([]), schemaVersion: 4 },
			error: /schema version 4/i
		},
		{
			name: "non-scalar schema version",
			body: { ...bulkEnvelope([]), schemaVersion: "must-not-leak" },
			error: /schema version of an invalid type/i
		},
		{
			name: "non-boolean credential presence",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com",
					credentialPresent: "true",
					lastVerification: null
				}
			]),
			error: /credentialPresent.*boolean/i
		},
		{
			name: "malformed verification result",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com",
					credentialPresent: true,
					lastVerification: { result: "maybe", observedAt: SERVER_TIME, statusCode: 200 }
				}
			]),
			error: /verification.*result/i
		},
		{
			name: "malformed verification timestamp",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com",
					credentialPresent: true,
					lastVerification: { result: "accepted", observedAt: "yesterday", statusCode: 200 }
				}
			]),
			error: /verification.*timestamp/i
		},
		{
			name: "inconsistent verification status",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com",
					credentialPresent: true,
					lastVerification: { result: "accepted", observedAt: SERVER_TIME, statusCode: 403 }
				}
			]),
			error: /verification.*status/i
		},
		{
			name: "secret token field on an instance item",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com",
					credentialPresent: true,
					lastVerification: null,
					token: "must-not-leak"
				}
			]),
			error: /unexpected field.*token/i
		},
		{
			name: "secret cookie field on the envelope",
			body: { ...bulkEnvelope([]), cookie: "must-not-leak" },
			error: /unexpected field.*cookie/i
		},
		{
			name: "non-origin instance URL",
			body: bulkEnvelope([
				{
					instanceUrl: "https://a.service-now.com/nav_to.do",
					credentialPresent: true,
					lastVerification: null
				}
			]),
			error: /instanceUrl.*origin/i
		}
	];

	it.each(invalidCases)("rejects $name instead of returning degraded data", async ({ body, error }) => {
		mockBulkResponse(response(200, body));

		const result = await handleListInstances({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toMatch(error);
		expect(result.content[0].text).not.toContain("must-not-leak");
		expect(mockExec).not.toHaveBeenCalled();
	});

	it("uses only the loopback bulk endpoint and never opens browser authentication", async () => {
		mockBulkResponse(response(200, bulkEnvelope([])));

		await handleListInstances({});
		await handleListInstances({ instanceUrl: "https://a.service-now.com" });

		expect(mockFetch).toHaveBeenCalledTimes(2);
		for (const call of mockFetch.mock.calls) {
			expect(String(call[0])).toBe(BULK_URL);
		}
		expect(mockExec).not.toHaveBeenCalled();
	});
});

describe("sortInstanceStatuses", () => {
	const base = (over: Partial<InstanceStatusReport>): InstanceStatusReport => ({
		instanceUrl: "https://a.service-now.com",
		credentialPresent: false,
		lastVerification: null,
		...over
	});

	it("sorts credential-less, unverified, then verified entries", () => {
		const sorted = sortInstanceStatuses([
			base({ instanceUrl: "https://verified.service-now.com", credentialPresent: true }),
			base({ instanceUrl: "https://missing.service-now.com" }),
			base({ instanceUrl: "https://unverified.service-now.com", credentialPresent: true })
		]);

		expect(sorted.map((item) => item.instanceUrl)).toEqual([
			"https://missing.service-now.com",
			"https://unverified.service-now.com",
			"https://verified.service-now.com"
		]);
	});

	it("uses newest observation time and then origin as deterministic tie-breakers", () => {
		const sorted = sortInstanceStatuses([
			base({ instanceUrl: "https://z.service-now.com" }),
			base({
				instanceUrl: "https://older.service-now.com",
				credentialPresent: true,
				lastVerification: accepted("2026-09-25T10:00:00.000Z")
			}),
			base({ instanceUrl: "https://a.service-now.com" }),
			base({
				instanceUrl: "https://newer.service-now.com",
				credentialPresent: true,
				lastVerification: accepted("2026-09-25T11:00:00.000Z")
			})
		]);

		expect(sorted.map((item) => item.instanceUrl)).toEqual([
			"https://a.service-now.com",
			"https://z.service-now.com",
			"https://newer.service-now.com",
			"https://older.service-now.com"
		]);
	});

	it("does not mutate its input", () => {
		const input = [
			base({ instanceUrl: "https://z.service-now.com" }),
			base({ instanceUrl: "https://a.service-now.com" })
		];

		sortInstanceStatuses(input);

		expect(input.map((item) => item.instanceUrl)).toEqual([
			"https://z.service-now.com",
			"https://a.service-now.com"
		]);
	});
});
