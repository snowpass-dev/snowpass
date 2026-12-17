/**
 * getSystemLogs handler tests
 *
 * Seams under test (mocked-instance HTTP style, as in getTableData.test.ts):
 * shaped record output (level labels, parsed context_map), the canonical
 * envelope on empty results, invalid time filters, the 403 mapping, and the
 * wire-level query composition.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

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
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { getSystemLogsTool, handleGetSystemLogs } from "./getSystemLogs.js";

function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
}) {
	const { statusCode = 200, body = { result: [] } } = options;
	return {
		statusCode,
		headers: {
			"content-type": "application/json"
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

async function callAndGetPayload(
	args: Parameters<typeof handleGetSystemLogs>[0]
): Promise<{ records: Array<Record<string, any>>; meta: Record<string, any> }> {
	const result = await handleGetSystemLogs(args);
	return JSON.parse(result.content[0].text);
}

const MOCK_LOG = {
	sys_id: "0f1e2d3c4b5a67890123456789abcdef",
	level: "2",
	source: "sn_aci",
	message: "Error retrieving transcript for conversation null",
	sys_created_on: "2026-10-07 15:47:01",
	sys_created_by: "conv-insights-svc-account",
	sys_class_name: "syslog_app_scope",
	context_map: JSON.stringify({
		_scope: "sn_aci",
		_thread_name: "glide.scheduler.worker.0",
		_logged_in_user: "system",
		_txid: "641b48e5ff73",
		caller: "com.glide.schedule_v2.SchedulerWorkerThread",
		job_name: "check_unprocessed_conversations",
		_system_id: "192.168.29.143:node-a"
	})
};

describe("getSystemLogs tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	it("has the correct name and telemetry-friendly schema", () => {
		expect(getSystemLogsTool.name).toBe("get_system_logs");
		const props = getSystemLogsTool.inputSchema.properties as Record<string, unknown>;
		for (const key of [
			"instanceUrl",
			"limit",
			"offset",
			"order_by",
			"order_dir",
			"query",
			"since_minutes",
			"since",
			"until",
			"level",
			"min_level",
			"source",
			"message_like",
			"created_by"
		]) {
			expect(props[key], key).toBeDefined();
		}
	});

	it("shapes records: level label, level_code, parsed context", async () => {
		(request as Mock).mockResolvedValueOnce(
			createMockResponse({ body: { result: [MOCK_LOG] } })
		);

		const { records, meta } = await callAndGetPayload({ min_level: "warn", since_minutes: 60 });

		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({
			sys_id: MOCK_LOG.sys_id,
			level: "error",
			level_code: "2",
			source: "sn_aci",
			message: MOCK_LOG.message,
			sys_created_on: MOCK_LOG.sys_created_on,
			sys_created_by: MOCK_LOG.sys_created_by,
			sys_class_name: "syslog_app_scope"
		});
		expect(records[0].context).toEqual({
			scope: "sn_aci",
			thread: "glide.scheduler.worker.0",
			logged_in_user: "system",
			txid: "641b48e5ff73",
			caller: "com.glide.schedule_v2.SchedulerWorkerThread",
			job_name: "check_unprocessed_conversations",
			system_id: "192.168.29.143:node-a"
		});
		expect(meta.returned).toBe(1);
	});

	it("yields null context when context_map is absent or unparseable", async () => {
		(request as Mock).mockResolvedValueOnce(
			createMockResponse({
				body: {
					result: [
						{ sys_id: "a", level: "1" },
						{ sys_id: "b", level: "1", context_map: "{not json" }
					]
				}
			})
		);

		const { records } = await callAndGetPayload({});

		expect(records[0].context).toBeNull();
		expect(records[1].context).toBeNull();
		expect(records[0].level).toBe("warn");
	});

	it("returns the empty envelope (not an error) when the table has no rows", async () => {
		(request as Mock).mockResolvedValueOnce(createMockResponse({ body: { result: [] } }));

		const { records, meta } = await callAndGetPayload({});

		expect(records).toEqual([]);
		expect(meta.returned).toBe(0);
		expect(meta.hasMore).toBe(false);
		expect(meta.nextOffset).toBeNull();
	});

	it("maps HTTP 403 to an access-denied tool error", async () => {
		(request as Mock).mockResolvedValueOnce(
			createMockResponse({
				statusCode: 403,
				body: { error: { message: "Insufficient rights" } }
			})
		);

		const result = await handleGetSystemLogs({});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Access to syslog was denied (403)");
	});

	it("maps invalid absolute times to a tool error, not a guess", async () => {
		const result = await handleGetSystemLogs({ since: "not-a-date" });

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Invalid time filter");
	});

	it("rejects until at or before since", async () => {
		const result = await handleGetSystemLogs({
			since: "2026-10-07 15:00:00",
			until: "2026-10-07 15:00:00"
		});

		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Invalid time filter");
	});

	it("sends the composed encoded query with the ORDERBY clause appended by buildListParams", async () => {
		(request as Mock).mockResolvedValueOnce(createMockResponse({ body: { result: [] } }));

		await callAndGetPayload({
			level: "error",
			since: "2026-10-07T15:00:00Z",
			source: "sn_aci",
			query: "sys_class_name=syslog_app_scope"
		});

		const calledUrl = new URL((request as Mock).mock.calls[0][0]);
		expect(calledUrl.pathname).toContain("/api/now/table/syslog");
		const query = calledUrl.searchParams.get("sysparm_query") ?? "";
		// Decoded: sys_created_on>=2026-10-07 15:00:00^level=2^source=sn_aci^sys_class_name=syslog_app_scope^ORDERBYDESCsys_created_on
		expect(query).toBe(
			"sys_created_on>=2026-10-07 15:00:00^level=2^source=sn_aci^sys_class_name=syslog_app_scope^ORDERBYDESCsys_created_on^ORDERBYsys_id"
		);
		expect(calledUrl.searchParams.get("sysparm_limit")).toBe("20");
		expect(calledUrl.searchParams.get("sysparm_offset")).toBe("0");
		expect(calledUrl.searchParams.get("sysparm_fields")).toBe(
			"sys_id,level,source,message,sys_created_on,sys_created_by,sys_class_name,context_map"
		);
	});

	it("clamps limit and reports it in meta.notes", async () => {
		(request as Mock).mockResolvedValueOnce(createMockResponse({ body: { result: [] } }));

		const { meta } = await callAndGetPayload({ limit: 500 });

		const calledUrl = (request as Mock).mock.calls[0][0];
		expect(calledUrl).toContain("sysparm_limit=100");
		expect(meta.limit).toBe(100);
		expect(meta.notes.some((note: string) => note.includes("500") && note.includes("100"))).toBe(true);
	});

	// Note: no unit test passes a truthy `instanceUrl` — that path resolves
	// credentials from the local store (possibly opening a login flow) and
	// is covered by transport-level integration, not by these mocks.
});
