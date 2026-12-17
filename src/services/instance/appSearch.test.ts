/**
 * Instance app-search service tests (issue #158).
 *
 * Seams: mock-instance HTTP boundary — wire-level URL/query params of the
 * TWO table requests (v_plugin + sys_scope), the case-insensitive LIKE
 * operator on the wire, result tagging, and error propagation. HTTP is
 * mocked at the undici boundary.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			browserServerPort: "9999"
		}
	}
}));

// Resolve the per-call context ourselves so instance targeting is observable
// at the wire boundary (and no credential-store read happens in unit tests).
vi.mock("../../auth/contextResolver.js", () => ({
	resolveContext: vi.fn()
}));

// Import after mocks are set up
import { request } from "undici";
import { resolveContext } from "../../auth/contextResolver.js";
import { searchInstanceApps } from "./appSearch.js";

const INSTANCE = "https://acme.service-now.com";

const PLUGIN_ROWS = [
	{ id: "com.snc.incident", name: "Incident Management", version: "1.0.0", active: "true" },
	{ id: "com.snc.core", name: "Core", version: "2.5.1", active: "false" }
];

const APP_ROWS = [
	{ scope: "x_snc_itil_app", name: "ITIL App", active: "true" },
	{ scope: "x_snc_hrsd", name: "HRSD", version: "3.2", active: "true" }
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

/** Answer each table request with its own rows, independent of call order. */
function mockTableResponses(options: {
	plugins?: unknown;
	apps?: unknown;
	statusCode?: number;
}) {
	(request as Mock).mockImplementation(async (url: string) => {
		if (url.includes("/api/now/table/v_plugin")) {
			return createMockResponse({
				statusCode: options.statusCode,
				body: { result: options.plugins ?? [] }
			});
		}
		if (url.includes("/api/now/table/sys_scope")) {
			return createMockResponse({
				statusCode: options.statusCode,
				body: { result: options.apps ?? [] }
			});
		}
		throw new Error(`unexpected request: ${url}`);
	});
}

function callFor(table: "v_plugin" | "sys_scope"): URL {
	const call = (request as Mock).mock.calls.find(([url]) =>
		String(url).includes(`/api/now/table/${table}`)
	);
	if (!call) throw new Error(`no request made to ${table}`);
	return new URL(call[0] as string);
}

describe("searchInstanceApps", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockResolvedValue({
			baseUrl: INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		});
	});

	it("answers with exactly TWO requests — one per table (v_plugin and sys_scope)", async () => {
		mockTableResponses({ plugins: PLUGIN_ROWS, apps: APP_ROWS });

		await searchInstanceApps(INSTANCE, "incident");

		expect(request).toHaveBeenCalledTimes(2);
		expect(callFor("v_plugin").pathname).toBe("/api/now/table/v_plugin");
		expect(callFor("sys_scope").pathname).toBe("/api/now/table/sys_scope");
	});

	it("searches both tables with the case-insensitive LIKE operator on name", async () => {
		mockTableResponses({ plugins: PLUGIN_ROWS, apps: APP_ROWS });

		// The query travels verbatim; case-insensitivity is the ServiceNow
		// LIKE operator's documented behaviour (ServiceNow has no ILIKE).
		await searchInstanceApps(INSTANCE, "Incident");

		for (const table of ["v_plugin", "sys_scope"] as const) {
			const query = callFor(table).searchParams.get("sysparm_query");
			expect(query).toMatch(/^nameLIKEIncident$/);
			expect(query).not.toMatch(/ILIKE/);
		}
	});

	it("requests only the five tagged fields from each table", async () => {
		mockTableResponses({ plugins: PLUGIN_ROWS, apps: APP_ROWS });

		await searchInstanceApps(INSTANCE, "incident");

		expect(callFor("v_plugin").searchParams.get("sysparm_fields")).toBe(
			"id,name,version,active"
		);
		expect(callFor("sys_scope").searchParams.get("sysparm_fields")).toBe(
			"scope,name,version,active"
		);
	});

	it("routes both requests to the targeted instance", async () => {
		mockTableResponses({ plugins: PLUGIN_ROWS, apps: APP_ROWS });

		await searchInstanceApps(INSTANCE, "incident");

		expect(resolveContext).toHaveBeenCalledTimes(2);
		expect(resolveContext).toHaveBeenCalledWith(INSTANCE);
	});

	it("tags every result with type/id/name/version/active — plugins and apps alike", async () => {
		mockTableResponses({ plugins: PLUGIN_ROWS, apps: APP_ROWS });

		const results = await searchInstanceApps(INSTANCE, "incident");

		expect(results).toEqual([
			{ type: "plugin", id: "com.snc.incident", name: "Incident Management", version: "1.0.0", active: true },
			{ type: "plugin", id: "com.snc.core", name: "Core", version: "2.5.1", active: false },
			{ type: "app", id: "x_snc_itil_app", name: "ITIL App", version: null, active: true },
			{ type: "app", id: "x_snc_hrsd", name: "HRSD", version: "3.2", active: true }
		]);

		// Every result carries all five keys — no omissions on either type.
		for (const result of results) {
			expect(Object.keys(result).sort()).toEqual(["active", "id", "name", "type", "version"]);
		}
	});

	it("returns an empty list when neither table matches", async () => {
		mockTableResponses({ plugins: [], apps: [] });

		expect(await searchInstanceApps(INSTANCE, "no-such-thing")).toEqual([]);
	});

	it("skips malformed rows instead of emitting partial results", async () => {
		mockTableResponses({
			plugins: [{ id: "com.snc.core" }, { name: "No id" }, null],
			apps: [{ scope: "x_ok", name: "Ok", active: "true" }]
		});

		const results = await searchInstanceApps(INSTANCE, "incident");

		expect(results).toEqual([
			{ type: "app", id: "x_ok", name: "Ok", version: null, active: true }
		]);
	});

	it("throws when either table answers with an error status", async () => {
		mockTableResponses({ statusCode: 403, plugins: [], apps: [] });

		await expect(searchInstanceApps(INSTANCE, "incident")).rejects.toThrow(
			"ServiceNow API error: 403"
		);
	});
});
