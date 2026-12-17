/**
 * get_instance_info tool tests (issue #183)
 *
 * Seams under test:
 * - tool-handler seam: args -> MCP response, response field ORDER
 *   (instanceName, instanceId, buildDate, buildTag, instanceType, schedulers,
 *   instanceDomain, helpVersion, upgradeState, upgradeStateNote) and
 *   verbatim property reporting — nothing is parsed or inferred
 * - schema-v2 credential-status seam: ONE bulk metadata read answers the
 *   preflight. A missing origin, a rejection tombstone, an unverified
 *   generation and a verified generation each get their own behavior; the
 *   browser flow is never opened and the instance is never contacted for the
 *   first two. Credential state is NOT reported in the response — the `hint`
 *   is the only signal that the instance was never contacted
 * - named-instance action seam: the action runs through the shared,
 *   generation-aware lifecycle, and a terminal `credential_rejected` reaches
 *   the caller with its stable reason
 * - mock-instance HTTP boundary: the single batched `sys_properties` query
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
import { getInstanceInfoTool, handleGetInstanceInfo } from "./getInstanceInfo.js";

const mockCapture = vi.mocked(captureInstanceSession);
const mockPeek = vi.mocked(peekStoredInstanceStatus);
const INSTANCE = "https://acme.service-now.com";

const ACCEPTED = { result: "accepted", at: "2026-09-25T11:00:00.000Z", statusCode: 200 } as const;
const REJECTED = { result: "rejected", at: "2026-09-25T09:00:00.000Z", statusCode: 401 } as const;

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

const WAR = "glide-australia-02-11-2026__patch5w39-09-18-2026_09-23-2026_1511.zip";

/** sys_properties rows as the batched query returns them, verbatim. */
function propertyRows(overrides: Partial<Record<string, string>> = {}) {
	const values: Record<string, string> = {
		instance_name: "acme",
		instance_id: "5a3e9f6493db7a50611eddd548373cae",
		"glide.buildtag.last": "glide-australia-02-11-2026__patch5w39-09-18-2026",
		"glide.builddate.last": "09-23-2026_1511",
		"sn_appclient.instance_type": "demonstration",
		"glide.sys.schedulers": "8",
		"glide.sg.deeplink.instance_domain": "service-now.com",
		"com.glide.embedded_help.version": "australia",
		"glide.war": WAR,
		"glide.war.assigned": WAR,
		...overrides
	};
	return Object.entries(values).map(([name, value]) => ({ name, value }));
}

/** The credential states for the instance under test, as the peek reports them. */
const STORES = {
	/** Present, accepted evidence: the tool may contact the instance. */
	verified: { instanceUrl: INSTANCE, credentialPresent: true, lastCapturedAt: null, lastVerification: ACCEPTED },
	/** Present, no observed outcome yet: also actionable. */
	unverified: { instanceUrl: INSTANCE, credentialPresent: true, lastCapturedAt: null, lastVerification: null },
	/** Rejected tombstone: no usable credentials, rejection still visible. */
	rejected: { instanceUrl: INSTANCE, credentialPresent: false, lastCapturedAt: null, lastVerification: REJECTED },
	/** The store has never seen this origin. */
	missing: null
};

function mockBulk(summary: (typeof STORES)[keyof typeof STORES]) {
	mockPeek.mockResolvedValue(summary);
}

function parse(result: { content: { text: string }[] }) {
	return JSON.parse(result.content[0].text);
}

describe("getInstanceInfoTool", () => {
	it("requires a single instanceUrl argument", () => {
		expect(getInstanceInfoTool.name).toBe("get_instance_info");
		expect(getInstanceInfoTool.title).toBe("Get Instance Info");
		expect(Object.keys(getInstanceInfoTool.inputSchema.properties ?? {})).toEqual(["instanceUrl"]);
		expect(getInstanceInfoTool.inputSchema.required).toEqual(["instanceUrl"]);
	});

	it("documents the one-round-trip shape and its peek-only guarantee", () => {
		expect(getInstanceInfoTool.description).toMatch(/peek-only/i);
		expect(getInstanceInfoTool.description).toMatch(/browser/i);
	});

	it("documents the upgrade-state contract and its ambiguity", () => {
		expect(getInstanceInfoTool.description).toMatch(/upgradeState/);
		expect(getInstanceInfoTool.description).toMatch(/in-sync/);
		expect(getInstanceInfoTool.description).toMatch(/glide\.war\.assigned/);
		// Both outcomes must be named — the pair cannot tell them apart.
		expect(getInstanceInfoTool.description).toMatch(/in flight/);
		expect(getInstanceInfoTool.description).toMatch(/rolled back/);
	});

	it("says values are reported verbatim rather than parsed into a family", () => {
		expect(getInstanceInfoTool.description).toMatch(/exactly as the instance stores/i);
		expect(getInstanceInfoTool.description).not.toMatch(/release name \+ patch parsed/i);
	});

	it("points credential-state questions at list_instances", () => {
		expect(getInstanceInfoTool.description).toMatch(/list_instances/);
	});

	it("does not advertise a credential status block it no longer returns", () => {
		expect(getInstanceInfoTool.description).not.toMatch(/credentialPresent|lastVerification/);
	});
});

describe("handleGetInstanceInfo", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockResolvedValue({
			baseUrl: INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		});
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: propertyRows() } }));
	});

	describe("credential present (peek seam)", () => {
		it("returns every property verbatim, in the specified order", async () => {
			mockBulk(STORES.verified);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(Object.keys(payload)).toEqual([
				"instanceName",
				"instanceId",
				"buildDate",
				"buildTag",
				"instanceType",
				"schedulers",
				"instanceDomain",
				"helpVersion",
				"upgradeState",
				"upgradeStateNote"
			]);
			expect(payload.instanceName).toBe("acme");
			expect(payload.instanceId).toBe("5a3e9f6493db7a50611eddd548373cae");
			expect(payload.buildDate).toBe("09-23-2026_1511");
			expect(payload.buildTag).toBe("glide-australia-02-11-2026__patch5w39-09-18-2026");
			expect(payload.instanceType).toBe("demonstration");
			expect(payload.schedulers).toBe("8");
			expect(payload.instanceDomain).toBe("service-now.com");
			expect(payload.helpVersion).toBe("australia");
			expect(payload.upgradeState).toBe("in-sync");
			expect(payload.upgradeStateNote).toMatch(/no upgrade is in flight/i);
			expect(payload).not.toHaveProperty("hint");
		});

		it("reports no instanceFamily — the build tag is returned unparsed", async () => {
			mockBulk(STORES.verified);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			// Nothing infers a family: the caller gets the raw tag and the
			// help-content version and correlates them if they want to.
			expect(payload).not.toHaveProperty("instanceFamily");
			expect(payload.buildTag).toContain("__patch5w39");
		});

		it("never leaks a secret, a generation ID or a removed status field", async () => {
			mockBulk(STORES.verified);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(JSON.stringify(payload)).not.toMatch(
				/\bauthenticatedOn\b|\bsource\b|\btoken\b|\bcookie\b|generationId|refreshTime|gen-acme/
			);
		});

		it("reads status with ONE local peek and never a capture", async () => {
			mockBulk(STORES.verified);

			await handleGetInstanceInfo({ instanceUrl: INSTANCE });

			expect(mockPeek).toHaveBeenCalledTimes(1);
			expect(mockPeek).toHaveBeenCalledWith(INSTANCE);
			expect(mockCapture).not.toHaveBeenCalled();
		});

		it("still contacts the instance when the generation has no verification evidence", async () => {
			mockBulk(STORES.unverified);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			// Present-but-unverified is actionable. The response no longer
			// reports credential state, so what matters is that it proceeds
			// and returns data rather than degrading to a hint.
			expect(payload.instanceName).toBe("acme");
			expect(payload).not.toHaveProperty("hint");
			expect(request).toHaveBeenCalledTimes(1);
		});

		it("answers with ONE batched sys_properties round-trip through the shared action path", async () => {
			mockBulk(STORES.verified);

			await handleGetInstanceInfo({ instanceUrl: INSTANCE });

			// The action runs against the requested origin through the shared
			// credential-aware request path.
			expect(resolveContext).toHaveBeenCalledWith(INSTANCE);
			expect(request).toHaveBeenCalledTimes(1);
			const url = new URL((request as Mock).mock.calls[0][0] as string);
			expect(url.pathname).toBe("/api/now/table/sys_properties");
			expect(url.searchParams.get("sysparm_query")).toBe(
				"nameINinstance_name,instance_id,glide.buildtag.last,glide.builddate.last," +
					"sn_appclient.instance_type,glide.sys.schedulers," +
					"glide.sg.deeplink.instance_domain,com.glide.embedded_help.version," +
					"glide.war,glide.war.assigned"
			);
		});

		it("flags an upgrade in flight when the two WAR properties differ", async () => {
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({
					body: {
						result: propertyRows({
							"glide.war": "glide-australia-02-11-2026__patch5w39-09-18-2026_09-24-2026_0900.zip",
							"glide.war.assigned": "glide-australia-02-11-2026__patch5w39-09-18-2026_09-23-2026_1511.zip"
						})
					}
				})
			);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(payload.upgradeState).toBe("mismatch");
			expect(payload.upgradeStateNote).toMatch(/in flight/i);
			expect(payload.upgradeStateNote).toMatch(/rolled back/i);
		});

		it("reports unknown when neither WAR property is readable", async () => {
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({
					body: {
						result: propertyRows({ "glide.war": "", "glide.war.assigned": "" })
					}
				})
			);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(payload.upgradeState).toBe("unknown");
		});

		it("returns a build tag with no patch segment unchanged", async () => {
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({
					body: {
						result: propertyRows({
							"glide.buildtag.last": "glide-trackjanus-02-19-2026",
							"com.glide.embedded_help.version": "zurich"
						})
					}
				})
			);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			// A family-less tag and a help version that diverges from it are
			// both passed through untouched; no reconciliation is attempted.
			expect(payload.buildTag).toBe("glide-trackjanus-02-19-2026");
			expect(payload.helpVersion).toBe("zurich");
		});

		it("returns an isError response when the instance answers with an error", async () => {
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({ statusCode: 403, body: { error: "denied" } })
			);

			const result = await handleGetInstanceInfo({ instanceUrl: INSTANCE });

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toContain("ServiceNow API error: 403");
		});

		it("surfaces a terminal credential_rejected action failure with its stable reason", async () => {
			mockBulk(STORES.unverified);
			vi.mocked(resolveContext).mockRejectedValue(new CredentialRejectedError(INSTANCE));

			const result = await handleGetInstanceInfo({ instanceUrl: INSTANCE });

			expect(result).toHaveProperty("isError", true);
			// The reason reaches the caller verbatim: no second browser loop, and
			// the caller is told to inspect status rather than retry blindly.
			expect(result.content[0].text).toContain("credential_rejected");
			expect(result.content[0].text).toContain("list_instances");
			expect(mockCapture).not.toHaveBeenCalled();
		});
	});

	describe("no usable credentials (peek seam)", () => {
		it("answers a rejection tombstone with a hint — no browser, no instance contact", async () => {
			mockBulk(STORES.rejected);

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			// Response fields keep the specified order; unknowns are null.
			expect(Object.keys(payload)).toEqual([
				"instanceName",
				"instanceId",
				"buildDate",
				"buildTag",
				"instanceType",
				"schedulers",
				"instanceDomain",
				"helpVersion",
				"upgradeState",
				"upgradeStateNote",
				"hint"
			]);
			for (const field of [
				"instanceName",
				"instanceId",
				"buildDate",
				"buildTag",
				"instanceType",
				"schedulers",
				"instanceDomain",
				"helpVersion",
				"upgradeState",
				"upgradeStateNote"
			]) {
				expect(payload[field]).toBeNull();
			}
			// The rejection stays visible instead of being flattened to
			// "not authenticated" — the hint is the only signal now that the
			// auth block is gone.
			expect(payload.hint).toMatch(/rejected/i);
			expect(payload.hint).toMatch(/2026-09-25T09:00:00\.000Z/);
			expect(payload.hint).toMatch(/list_instances/);

			// Peek-only: the browser flow never opened and the instance was
			// never contacted (no 60-second wait, no sys_properties query).
			expect(mockCapture).not.toHaveBeenCalled();
			expect(request).not.toHaveBeenCalled();
			expect(mockPeek).toHaveBeenCalledTimes(1);
		});

		it("distinguishes a never-authenticated origin from a rejected one", async () => {
			mockBulk(STORES.missing);

			const missing = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));
			vi.clearAllMocks();
			mockBulk(STORES.rejected);
			const rejected = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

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

			const payload = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(payload.hint).toMatch(/no credentials are stored/i);
			expect(request).not.toHaveBeenCalled();
		});

		it("separates 'never contacted' from 'read it, properties absent'", async () => {
			// Both look like nulls; only the hint tells them apart.
			mockBulk(STORES.missing);
			const peekOnly = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			vi.clearAllMocks();
			mockBulk(STORES.verified);
			(request as Mock).mockResolvedValue(
				createMockResponse({ body: { result: [{ name: "instance_name", value: "acme" }] } })
			);
			const readButEmpty = parse(await handleGetInstanceInfo({ instanceUrl: INSTANCE }));

			expect(peekOnly.instanceName).toBeNull();
			expect(peekOnly.hint).toBeTruthy();
			expect(readButEmpty.instanceName).toBe("acme");
			expect(readButEmpty).not.toHaveProperty("hint");
			// Absent properties read null, and the upgrade pair is genuinely unknown.
			expect(readButEmpty.buildTag).toBeNull();
			expect(readButEmpty.upgradeState).toBe("unknown");
		});

		it("stays peek-only for a malformed instanceUrl", async () => {
			const result = await handleGetInstanceInfo({ instanceUrl: "acme" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Invalid instanceUrl");
			expect(mockPeek).not.toHaveBeenCalled();
			expect(mockCapture).not.toHaveBeenCalled();
			expect(request).not.toHaveBeenCalled();
		});
	});

	describe("unreadable local store", () => {
		it("reports an unreadable store as an explicit error, not as missing credentials", async () => {
			mockPeek.mockRejectedValue(new Error("credential metadata unreadable: EACCES"));

			const result = await handleGetInstanceInfo({ instanceUrl: INSTANCE });

			expect(result).toHaveProperty("isError", true);
			expect(result.content[0].text).toMatch(/EACCES/);
			expect(request).not.toHaveBeenCalled();
			expect(mockCapture).not.toHaveBeenCalled();
		});
	});
});
