/**
 * Throttle retry and 414 handling in requestJson
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("undici", () => ({ request: vi.fn() }));

import { request } from "undici";
import {
	requestJson,
	throttleDelayMs,
	setThrottleSleepForTests,
	MAX_THROTTLE_RETRIES,
	MAX_THROTTLE_WAIT_MS
} from "./jsonRequest.js";

const URL_ = "https://dev123456.service-now.com/api/now/table/incident";

function response(statusCode: number, headers: Record<string, string> = {}, text = "") {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: {
			async *[Symbol.asyncIterator]() {
				if (text) yield Buffer.from(text);
			},
			dump: vi.fn().mockResolvedValue(undefined),
			json: vi.fn().mockResolvedValue({ result: [] })
		}
	} as any;
}

describe("requestJson throttling", () => {
	const waits: number[] = [];
	beforeEach(() => {
		vi.clearAllMocks();
		waits.length = 0;
		setThrottleSleepForTests(async (ms) => {
			waits.push(ms);
		});
	});

	it("retries a throttled GET after Retry-After and returns the success", async () => {
		(request as Mock)
			.mockResolvedValueOnce(response(429, { "retry-after": "2" }))
			.mockResolvedValueOnce(response(200));
		const result = await requestJson(URL_, { method: "GET" });
		expect(result.statusCode).toBe(200);
		expect(waits).toEqual([2000]);
	});

	it("retries a 503 with exponential backoff when no Retry-After is given", async () => {
		(request as Mock)
			.mockResolvedValueOnce(response(503))
			.mockResolvedValueOnce(response(503))
			.mockResolvedValueOnce(response(200));
		await requestJson(URL_, {});
		expect(waits).toHaveLength(2);
		expect(waits[0]).toBeGreaterThanOrEqual(1000);
		expect(waits[1]).toBeGreaterThanOrEqual(2000);
	});

	it("gives up after the retry budget and returns the last 429", async () => {
		(request as Mock).mockResolvedValue(response(429, { "retry-after": "1" }));
		const result = await requestJson(URL_, { method: "GET" });
		expect(result.statusCode).toBe(429);
		expect(request).toHaveBeenCalledTimes(MAX_THROTTLE_RETRIES + 1);
	});

	it("never retries a write", async () => {
		(request as Mock).mockResolvedValue(response(429, { "retry-after": "1" }));
		const result = await requestJson(URL_, { method: "POST" });
		expect(result.statusCode).toBe(429);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("does not wait out a long Retry-After", async () => {
		(request as Mock).mockResolvedValue(response(429, { "retry-after": "3600" }));
		await requestJson(URL_, { method: "GET" });
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("turns an HTML 414 into a query-too-long explanation", async () => {
		(request as Mock).mockResolvedValue(
			response(414, { "content-type": "text/html" }, "<html>Request-URI Too Large</html>")
		);
		await expect(requestJson(URL_, {})).rejects.toThrow(/request_too_large.*about 8 KB/s);
	});
});

describe("throttleDelayMs", () => {
	it("reads Retry-After seconds and HTTP dates", () => {
		expect(throttleDelayMs("5", 0)).toBe(5000);
		const soon = new Date(Date.now() + 3000).toUTCString();
		expect(throttleDelayMs(soon, 0)).toBeGreaterThan(1000);
		expect(throttleDelayMs(String(MAX_THROTTLE_WAIT_MS / 1000 + 1), 0)).toBeNull();
		expect(throttleDelayMs("garbage", 0)).toBeNull();
	});
});
