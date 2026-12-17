/**
 * search_instance_apps tool tests (issues #158, #183)
 *
 * Seams under test:
 * - tool-handler seam: args -> MCP response, end-to-end result tagging
 *   (every result carries type/id/name/version/active)
 * - schema-v2 credential-status seam: ONE bulk metadata read answers the
 *   preflight, and a never-authenticated origin is reported differently from
 *   one whose credentials were rejected. The browser flow is never opened and
 *   the instance is never contacted for either
 * - named-instance action seam: the search runs through the shared,
 *   generation-aware lifecycle, and a terminal `credential_rejected` reaches
 *   the caller with its stable reason
 * - mock-instance HTTP boundary: the two tagged table requests
 *   (v_plugin + sys_scope) with the case-insensitive LIKE query
 */
import { describe, it, expect, beforeEach, afterEach, vi, Mock } from "vitest";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the utils barrel — cuts the utils → clientCapabilities → server →
// toolsets cycle that would otherwise re-enter this tool mid-initialization.
vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	getErrorMessage: (error: unknown): string =>
		error instanceof Error ? error.message : String(error)
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic"
		}
	}
}));

// Resolve the per-call context ourselves so instance targeting is observable
// at the wire boundary.
vi.mock("../../auth/contextResolver.js", () => ({
	resolveContext: vi.fn()
}));

// Peek-only guarantee: the browser capture must never trigger here
vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));
vi.mock("@auth/instanceCredentials.js", async () => {
	const actual = await vi.importActual<object>("@auth/instanceCredentials.js");
	return { ...actual, peekStoredInstanceStatus: vi.fn() };
});

// Import after mocks are set up
import { request } from "undici";
import { AuthService } from "../../auth/index.js";
import { resolveContext } from "../../auth/contextResolver.js";
import { captureInstanceSession } from "@auth/browserLogin.js";
import { peekStoredInstanceStatus } from "@auth/instanceCredentials.js";
import { CredentialRejectedError } from "../../auth/withAuthRetry.js";
import {
	searchInstanceAppsTool,
	handleSearchInstanceApps
} from "./searchInstanceApps.js";

const mockCapture = vi.mocked(captureInstanceSession);
const mockPeek = vi.mocked(peekStoredInstanceStatus);
const INSTANCE = "https://acme.service-now.com";

const ACCEPTED = { result: "accepted", at: "2026-09-25T11:00:00.000Z", statusCode: 200 } as const;
const REJECTED = { result: "rejected", at: "2026-09-25T09:00:00.000Z", statusCode: 401 } as const;

const PLUGIN_ROWS = [
	{ id: "com.snc.incident", name: "Incident Management", version: "1.0.0", active: "true" }
];

const APP_ROWS = [
	{ scope: "x_snc_itil_app", name: "ITIL App", active: "true" }
];

function createMockResponse(options: { statusCode?: number; body?: unknown }) {
	const { statusCode = 200, body = {} } = options;
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: {
			json: vi.fn().mockResolvedValue(body),
			dump: vi.fn().mockResolvedValue(undefined),
			text: vi.fn().mockResolvedValue("")
		}
	};
}

const STORES = {
	verified: { instanceUrl: INSTANCE, credentialPresent: true, lastCapturedAt: null, lastVerification: ACCEPTED },
	unverified: { instanceUrl: INSTANCE, credentialPresent: true, lastCapturedAt: null, lastVerification: null },
	rejected: { instanceUrl: INSTANCE, credentialPresent: false, lastCapturedAt: null, lastVerification: REJECTED },
	missing: null
};

function mockBulk(summary: (typeof STORES)[keyof typeof STORES]) {
	mockPeek.mockResolvedValue(summary);
}

/** Answer each table request with its own rows, independent of call order. */
function mockTableResponses() {
	(request as Mock).mockImplementation(async (url: string) => {
		if (url.includes("/api/now/table/v_plugin")) {
			return createMockResponse({ body: { result: PLUGIN_ROWS } });
		}
		if (url.includes("/api/now/table/sys_scope")) {
			return createMockResponse({ body: { result: APP_ROWS } });
		}
		throw new Error(`unexpected request: ${url}`);
	});
}

function parse(result: { content: { text: string }[] }) {
	return JSON.parse(result.content[0].text);
}

describe("searchInstanceAppsTool", () => {
	it("requires instanceUrl and query", () => {
		expect(searchInstanceAppsTool.name).toBe("search_instance_apps");
		expect(searchInstanceAppsTool.title).toBe("Search Instance Apps");
		expect(
			Object.keys(searchInstanceAppsTool.inputSchema.properties ?? {})
		).toEqual(["instanceUrl", "query"]);
		expect(searchInstanceAppsTool.inputSchema.required).toEqual(["instanceUrl", "query"]);
	});

	it("documents one-call two-table search, case-insensitive matching, tagging and peek-only", () => {
		const description = searchInstanceAppsTool.description ?? "";
		// One call searches both tables.
		expect(description).toMatch(/v_plugin/i);
		expect(description).toMatch(/sys_scope/i);
		// Case-insensitive matching (ServiceNow's LIKE operator).
		expect(description).toMatch(/case-insensitive/i);
		// Result tagging shape.
		expect(description).toMatch(/type\/id\/name\/version\/active/);
		// Peek-only guarantee.
		expect(description).toMatch(/peek-only/i);
		expect(description).toMatch(/browser/i);
		// The two recovery states are advertised as distinct, and the removed
		// status fields are gone.
		expect(description).toMatch(/rejected/i);
		expect(description).not.toMatch(/authenticatedOn|refreshTime|\bsource\b/);
	});
});

describe("handleSearchInstanceApps", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockResolvedValue({
			baseUrl: INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		});
	});


	describe("credential present (schema-v2 bulk seam)", () => {
		it("returns every result tagged with type/id/name/version/active in ONE call", async () => {
			mockBulk(STORES.verified);
			mockTableResponses();

			const payload = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);

			expect(payload.results).toEqual([
				{
					type: "plugin",
					id: "com.snc.incident",
					name: "Incident Management",
					version: "1.0.0",
					active: true
				},
				{
					type: "app",
					id: "x_snc_itil_app",
					name: "ITIL App",
					version: null,
					active: true
				}
			]);

			// Tagging contract: all five keys on every result, both types.
			for (const result of payload.results) {
				expect(Object.keys(result).sort()).toEqual([
					"active",
					"id",
					"name",
					"type",
					"version"
				]);
			}
		});

		it("reads status with ONE bulk request and never a per-instance metadata call", async () => {
			mockBulk(STORES.verified);
			mockTableResponses();

			await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" });

			expect(mockPeek).toHaveBeenCalledTimes(1);
			expect(mockPeek).toHaveBeenCalledWith(INSTANCE);
			// The search itself runs against the requested origin through the
			// shared credential-aware request path.
			expect(resolveContext).toHaveBeenCalledWith(INSTANCE);
		});

		it("searches an unverified generation without claiming it was ever accepted", async () => {
			mockBulk(STORES.unverified);
			mockTableResponses();

			const payload = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);

			expect(payload.query).toBe("incident");
			expect(payload.results).toHaveLength(2);
			expect(payload).not.toHaveProperty("hint");
			expect(JSON.stringify(payload)).not.toMatch(
				/\bauthenticatedOn\b|\bsource\b|\btoken\b|\bcookie\b|generationId|refreshTime/
			);
		});

		it("searches both tables with the case-insensitive LIKE query at the HTTP seam", async () => {
			mockBulk(STORES.verified);
			mockTableResponses();

			await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "Incident" });

			// ONE tool call → exactly one query per table, no second search round.
			expect(request).toHaveBeenCalledTimes(2);
			const queries = (request as Mock).mock.calls.map(
				([url]) => new URL(url as string).searchParams.get("sysparm_query")
			);
			expect(queries).toHaveLength(2);
			for (const query of queries) {
				expect(query).toMatch(/^nameLIKEIncident$/);
				expect(query).not.toMatch(/ILIKE/);
			}
			const paths = (request as Mock).mock.calls.map(
				([url]) => new URL(url as string).pathname
			);
			expect(paths.sort()).toEqual([
				"/api/now/table/sys_scope",
				"/api/now/table/v_plugin"
			]);
		});

		it("returns an isError response when the instance answers with an error", async () => {
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({ statusCode: 403, body: { error: "denied" } })
			);

			const result = await handleSearchInstanceApps({
				instanceUrl: INSTANCE,
				query: "incident"
			});

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain("ServiceNow API error: 403");
		});

		it("surfaces a terminal credential_rejected action failure with its stable reason", async () => {
			mockBulk(STORES.unverified);
			vi.mocked(resolveContext).mockRejectedValue(new CredentialRejectedError(INSTANCE));

			const result = await handleSearchInstanceApps({
				instanceUrl: INSTANCE,
				query: "incident"
			});

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain("credential_rejected");
			expect(result.content[0].text).toContain("list_instances");
			expect(mockCapture).not.toHaveBeenCalled();
		});
	});

	describe("no usable credentials (schema-v2 bulk seam)", () => {
		it("answers a rejection tombstone with a hint — no browser, no instance contact", async () => {
			mockBulk(STORES.rejected);

			const payload = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);

			expect(Object.keys(payload)).toEqual(["query", "results", "hint"]);
			expect(payload.query).toBe("incident");
			expect(payload.results).toBeNull();
			// The rejection stays visible instead of being flattened to "not authenticated".
			expect(payload.hint).toMatch(/rejected/i);
			expect(payload.hint).toMatch(/2026-09-25T09:00:00\.000Z/);
			expect(payload.hint).toMatch(/list_instances/);

			// Peek-only: the browser flow never opened and the instance was
			// never contacted (no table query went out).
			expect(mockCapture).not.toHaveBeenCalled();
			expect(request).not.toHaveBeenCalled();
			expect(mockPeek).toHaveBeenCalledTimes(1);
		});

		it("distinguishes a never-authenticated origin from a rejected one", async () => {
			mockBulk(STORES.missing);

			const missing = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);
			vi.clearAllMocks();
			mockBulk(STORES.rejected);
			const rejected = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);

			expect(missing.hint).toMatch(/no credentials are stored/i);
			expect(missing.hint).toMatch(/no browser was opened/i);
			expect(missing.hint).not.toMatch(/rejected/i);

			expect(rejected.hint).toMatch(/rejected/i);
			expect(rejected.hint).not.toMatch(/no credentials are stored/i);

			// Neither state contacted the instance or opened a browser.
			expect(request).not.toHaveBeenCalled();
			expect(mockCapture).not.toHaveBeenCalled();
		});

		it("treats an origin missing from a populated store as never authenticated", async () => {
			mockBulk(STORES.missing);

			const payload = parse(
				await handleSearchInstanceApps({ instanceUrl: INSTANCE, query: "incident" })
			);

			expect(payload.results).toBeNull();
			expect(payload.hint).toMatch(/no credentials are stored/i);
			expect(request).not.toHaveBeenCalled();
		});

		it("stays peek-only for a malformed instanceUrl", async () => {
			const result = await handleSearchInstanceApps({
				instanceUrl: "acme",
				query: "incident"
			});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Invalid instanceUrl");
			expect(mockPeek).not.toHaveBeenCalled();
			expect(mockCapture).not.toHaveBeenCalled();
			expect(request).not.toHaveBeenCalled();
		});

		it("rejects an empty query without contacting anything", async () => {
			const result = await handleSearchInstanceApps({
				instanceUrl: INSTANCE,
				query: "   "
			});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("query");
			expect(mockPeek).not.toHaveBeenCalled();
			expect(request).not.toHaveBeenCalled();
		});
	});

	describe("unreadable local store", () => {
		it("reports an unreadable store as an explicit error, not as missing credentials", async () => {
			mockPeek.mockRejectedValue(new Error("credential metadata unreadable: EACCES"));

			const result = await handleSearchInstanceApps({
				instanceUrl: INSTANCE,
				query: "incident"
			});

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toMatch(/EACCES/);
			expect(request).not.toHaveBeenCalled();
			expect(mockCapture).not.toHaveBeenCalled();
		});
	});
});
