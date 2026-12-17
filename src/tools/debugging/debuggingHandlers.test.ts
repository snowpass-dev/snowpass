/**
 * Handler tests for the debugging tools other than get_system_logs:
 * get_transaction_logs, get_ecc_queue, get_email_log and get_scheduled_jobs.
 *
 * Same mocked-undici style as getSystemLogs.test.ts, so the shaped records,
 * the wire `sysparm_fields` (including the opt-in payload/body fields) and the
 * 403 -> access-denied mapping are exercised without a live instance.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

vi.mock("undici", () => ({
	request: vi.fn()
}));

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

import { request } from "undici";
import { handleGetTransactionLogs } from "./getTransactionLogs.js";
import { handleGetEccQueue } from "./getEccQueue.js";
import { handleGetEmailLog } from "./getEmailLog.js";
import { handleGetScheduledJobs } from "./getScheduledJobs.js";

function respond(statusCode: number, body: unknown) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

type HandlerResult = {
	content: Array<{ type: string; text: string }>;
	isError?: boolean;
};

// The handlers each declare their own arg shape; `any` lets one helper drive them all.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (args: any) => Promise<HandlerResult>;

async function payload(handler: Handler, args: Record<string, unknown>) {
	const result = await handler(args);
	return { result, data: JSON.parse(result.content[0].text) as Record<string, any> };
}

function lastRequestUrl(): URL {
	return new URL((request as Mock).mock.calls.at(-1)?.[0] as string);
}

describe("debugging handler coverage", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	it("get_transaction_logs shapes numeric metrics and requests its fields", async () => {
		(request as Mock).mockResolvedValueOnce(
			respond(200, {
				result: [
					{
						sys_id: "t1",
						type: "rest",
						url: "/api/now/table/syslog",
						sql_time: "11758",
						cpu_time: "14",
						sql_count: "32"
					}
				]
			})
		);

		const { data } = await payload(handleGetTransactionLogs, {});

		expect(data.records[0]).toMatchObject({
			sys_id: "t1",
			type: "rest",
			sql_time_ms: 11758,
			cpu_time_ms: 14,
			sql_count: 32
		});
		expect(lastRequestUrl().searchParams.get("sysparm_fields")).toContain("sql_time");
	});

	it("get_transaction_logs maps 403 and rejects negative thresholds", async () => {
		(request as Mock).mockResolvedValueOnce(respond(403, { error: { message: "no" } }));
		const forbidden = await handleGetTransactionLogs({});
		expect(forbidden.isError).toBe(true);
		expect(forbidden.content[0].text).toContain("Access to syslog_transaction was denied (403)");

		const negative = await handleGetTransactionLogs({ min_sql_time_ms: -1 });
		expect(negative.isError).toBe(true);
		expect(negative.content[0].text).toContain("min_sql_time_ms");
	});

	it("get_ecc_queue omits payloads by default and includes them on request", async () => {
		(request as Mock).mockResolvedValueOnce(
			respond(200, {
				result: [
					{
						sys_id: "e1",
						queue: "output",
						state: "error",
						agent: "mid.server.*",
						error_string: "boom"
					}
				]
			})
		);

		const base = await payload(handleGetEccQueue, {});
		expect(base.data.records[0]).toMatchObject({
			queue: "output",
			state: "error",
			payload: null,
			response_payload: null
		});
		expect(lastRequestUrl().searchParams.get("sysparm_fields")).not.toContain("payload");

		(request as Mock).mockResolvedValueOnce(
			respond(200, { result: [{ sys_id: "e2", payload: "x".repeat(5000), response_payload: "ok" }] })
		);
		const withPayload = await payload(handleGetEccQueue, { include_payload: true });
		expect(withPayload.data.records[0].payload).toHaveLength(4000 + "…[truncated]".length);
		expect(lastRequestUrl().searchParams.get("sysparm_fields")).toContain("payload,response_payload");
	});

	it("get_ecc_queue maps 403 to an access-denied tool error", async () => {
		(request as Mock).mockResolvedValueOnce(respond(403, {}));
		const result = await handleGetEccQueue({});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Access to ecc_queue was denied (403)");
	});

	it("get_email_log hides the body by default and includes it on request", async () => {
		(request as Mock).mockResolvedValueOnce(
			respond(200, { result: [{ sys_id: "m1", subject: "hi", state: "error" }] })
		);

		const base = await payload(handleGetEmailLog, {});
		expect(base.data.records[0]).toMatchObject({ subject: "hi", state: "error", body: null });
		expect(lastRequestUrl().searchParams.get("sysparm_fields")).not.toContain("body");

		(request as Mock).mockResolvedValueOnce(
			respond(200, { result: [{ sys_id: "m2", body: "y".repeat(10) }] })
		);
		const withBody = await payload(handleGetEmailLog, { include_body: true });
		expect(withBody.data.records[0].body).toBe("y".repeat(10));
		expect(lastRequestUrl().searchParams.get("sysparm_fields")).toContain("body");
	});

	it("get_email_log maps 403 to an access-denied tool error", async () => {
		(request as Mock).mockResolvedValueOnce(respond(403, {}));
		const result = await handleGetEmailLog({});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Access to sys_email was denied (403)");
	});

	it("get_scheduled_jobs maps state and applies the overdue override", async () => {
		(request as Mock).mockResolvedValueOnce(
			respond(200, {
				result: [{ sys_id: "j1", name: "Job", state: "0", next_action: "2026-10-07 12:00:00" }]
			})
		);

		const { data } = await payload(handleGetScheduledJobs, { state: "ready" });
		expect(data.records[0]).toMatchObject({ state: "ready", state_code: "0" });
		expect(decodeURIComponent(lastRequestUrl().searchParams.get("sysparm_query") ?? "")).toContain(
			"state=0"
		);

		(request as Mock).mockResolvedValueOnce(respond(200, { result: [] }));
		await payload(handleGetScheduledJobs, { overdue: true, state: "running" });
		const query = decodeURIComponent(lastRequestUrl().searchParams.get("sysparm_query") ?? "");
		expect(query).toContain("state=0^next_action<");
		expect(query).not.toContain("state=1");
	});

	it("get_scheduled_jobs maps 403 to an access-denied tool error", async () => {
		(request as Mock).mockResolvedValueOnce(respond(403, {}));
		const result = await handleGetScheduledJobs({});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Access to sys_trigger was denied (403)");
	});

	it("get_scheduled_jobs flags stale ready jobs in meta.notes", async () => {
		(request as Mock).mockResolvedValueOnce(
			respond(200, {
				result: [
					{
						sys_id: "j-old",
						name: "Old Job",
						state: "0",
						next_action: "2013-05-26 07:00:00"
					}
				]
			})
		);

		const { data } = await payload(handleGetScheduledJobs, {});
		expect(data.meta.notes.join(" ")).toContain("stale or orphaned");
	});
});
