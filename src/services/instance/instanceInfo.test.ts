/**
 * Instance-info service tests.
 *
 * Seams: mock-instance HTTP boundary — wire-level URL/query params of the
 * single batched `sys_properties` request, response mapping, and error
 * propagation. HTTP is mocked at the undici boundary.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			companionPort: "9999"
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
import { fetchInstanceProperties } from "./instanceInfo.js";

const INSTANCE = "https://dev12345.service-now.com";

const WAR = "glide-australia-02-11-2026__patch5w39-09-18-2026_09-23-2026_1511.zip";

const PROPERTY_ROWS = [
	{ name: "instance_name", value: "dev12345" },
	{ name: "instance_id", value: "5a3e9f6493db7a50611eddd548373cae" },
	{ name: "glide.buildtag.last", value: "glide-australia-02-11-2026__patch5w39-09-18-2026" },
	{ name: "glide.builddate.last", value: "09-23-2026_1511" },
	{ name: "sn_appclient.instance_type", value: "demonstration" },
	{ name: "glide.sys.schedulers", value: "8" },
	{ name: "glide.sg.deeplink.instance_domain", value: "service-now.com" },
	{ name: "com.glide.embedded_help.version", value: "australia" },
	{ name: "glide.war", value: WAR },
	{ name: "glide.war.assigned", value: WAR }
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

function requestedUrl(): URL {
	return new URL((request as Mock).mock.calls[0][0] as string);
}

describe("fetchInstanceProperties", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(resolveContext).mockResolvedValue({
			baseUrl: INSTANCE,
			authHeaders: { Authorization: "Basic dGVzdA==" }
		});
	});

	it("issues exactly ONE batched sys_properties request for the ten properties", async () => {
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: PROPERTY_ROWS } }));

		await fetchInstanceProperties(INSTANCE);

		expect(request).toHaveBeenCalledTimes(1);
		const url = requestedUrl();
		expect(url.origin).toBe(INSTANCE);
		expect(url.pathname).toBe("/api/now/table/sys_properties");
		expect(url.searchParams.get("sysparm_query")).toBe(
			"nameINinstance_name,instance_id,glide.buildtag.last,glide.builddate.last," +
				"sn_appclient.instance_type,glide.sys.schedulers," +
				"glide.sg.deeplink.instance_domain,com.glide.embedded_help.version," +
				"glide.war,glide.war.assigned"
		);
		expect(url.searchParams.get("sysparm_fields")).toBe("name,value");
		expect(url.searchParams.get("sysparm_limit")).toBe("10");
	});

	it("asks for the property names ServiceNow actually stores", async () => {
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: PROPERTY_ROWS } }));

		await fetchInstanceProperties(INSTANCE);

		// `nameIN` is an exact match: the un-suffixed spellings resolve to
		// nothing on a real instance, which is what made this tool return nulls.
		const query = requestedUrl().searchParams.get("sysparm_query") ?? "";
		expect(query).not.toMatch(/glide\.buildname/);
		expect(query).not.toMatch(/glide\.buildtag(?![\w.])/);
		expect(query).not.toMatch(/glide\.builddate(?![\w.])/);
	});

	it("routes the request to the targeted instance", async () => {
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: PROPERTY_ROWS } }));

		await fetchInstanceProperties(INSTANCE);

		expect(resolveContext).toHaveBeenCalledWith(INSTANCE);
	});

	it("maps name/value rows onto the typed properties regardless of row order", async () => {
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: PROPERTY_ROWS } }));

		const properties = await fetchInstanceProperties(INSTANCE);

		expect(properties).toEqual({
			instanceName: "dev12345",
			instanceId: "5a3e9f6493db7a50611eddd548373cae",
			buildDate: "09-23-2026_1511",
			buildTag: "glide-australia-02-11-2026__patch5w39-09-18-2026",
			instanceType: "demonstration",
			schedulers: "8",
			instanceDomain: "service-now.com",
			helpVersion: "australia",
			war: WAR,
			warAssigned: WAR
		});
	});

	it("reports schedulers verbatim, as the string sys_properties stores", async () => {
		(request as Mock).mockResolvedValue(createMockResponse({ body: { result: PROPERTY_ROWS } }));

		const properties = await fetchInstanceProperties(INSTANCE);

		expect(properties.schedulers).toBe("8");
		expect(typeof properties.schedulers).toBe("string");
	});

	it("reports properties the instance did not return as null", async () => {
		(request as Mock).mockResolvedValue(
			createMockResponse({ body: { result: [{ name: "instance_name", value: "dev12345" }] } })
		);

		const properties = await fetchInstanceProperties(INSTANCE);

		expect(properties).toEqual({
			instanceName: "dev12345",
			instanceId: null,
			buildDate: null,
			buildTag: null,
			instanceType: null,
			schedulers: null,
			instanceDomain: null,
			helpVersion: null,
			war: null,
			warAssigned: null
		});
	});

	it("throws when the instance answers with an error status", async () => {
		(request as Mock).mockResolvedValue(
			createMockResponse({ statusCode: 403, body: { error: "denied" } })
		);

		await expect(fetchInstanceProperties(INSTANCE)).rejects.toThrow("ServiceNow API error: 403");
	});
});
