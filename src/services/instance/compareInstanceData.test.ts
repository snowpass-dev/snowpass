import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("undici", () => ({ request: vi.fn() }));
vi.mock("../../auth/index.js", () => ({ withAuthRetry: vi.fn() }));

import { request } from "undici";
import { withAuthRetry } from "../../auth/index.js";
import { compareInstanceData } from "./compareInstanceData.js";

function response(result: Array<Record<string, unknown>>) {
	return {
		statusCode: 200,
		body: { json: vi.fn().mockResolvedValue({ result }) }
	};
}

describe("compareInstanceData service", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(withAuthRetry).mockImplementation(async (instanceUrl, callback) =>
			callback({
				baseUrl: instanceUrl as string,
				authHeaders: { "X-UserToken": "test-token" }
			})
		);
	});

	it("fetches both instances with the same query and returns a set diff", async () => {
		vi.mocked(request).mockImplementation(async (url: string) => {
			const parsed = new URL(url);
			if (parsed.origin === "https://dev.example.test") {
				return response([
					{ sys_id: "same", name: "Policy", active: false },
					{ sys_id: "dev-only", name: "Dev only" }
				]);
			}
			return response([
				{ sys_id: "same", name: "Policy", active: true },
				{ sys_id: "prod-only", name: "Prod only" }
			]);
		});

		const result = await compareInstanceData({
			instanceUrlA: "https://dev.example.test",
			instanceUrlB: "https://prod.example.test",
			table: "sys_properties",
			query: "nameLIKEpolicy",
			fields: "name,value",
			limit: 50,
			offset: 10
		});

		expect(result.diff.counts).toEqual({ onlyInA: 1, onlyInB: 1, changed: 1 });
		expect(result.diff.changed[0].changes).toEqual({ active: { old: false, new: true } });
		expect(request).toHaveBeenCalledTimes(2);

		const urls = vi.mocked(request).mock.calls.map(([url]) => new URL(String(url)));
		expect(urls.map((url) => url.pathname)).toEqual([
			"/api/now/table/sys_properties",
			"/api/now/table/sys_properties"
		]);
		for (const url of urls) {
			expect(url.searchParams.get("sysparm_query")).toBe("nameLIKEpolicy^ORDERBYsys_id");
			expect(url.searchParams.get("sysparm_limit")).toBe("50");
			expect(url.searchParams.get("sysparm_offset")).toBe("10");
			expect(url.searchParams.get("sysparm_fields")).toBe("name,value,sys_id");
		}
	});

	it("works for an arbitrary table and includes a custom match field", async () => {
		vi.mocked(request).mockImplementation(async (url: string) => {
			const parsed = new URL(url);
			if (parsed.origin === "https://dev-two.example.test") {
				return response([{ sys_id: "dev", name: "Widget", active: false }]);
			}
			return response([{ sys_id: "prod", name: "Widget", active: true }]);
		});

		const result = await compareInstanceData({
			instanceUrlA: "https://dev-two.example.test",
			instanceUrlB: "https://prod-two.example.test",
			table: "incident",
			match_by: "name",
			fields: "name,active"
		});

		expect(result.diff.onlyInA).toEqual([]);
		expect(result.diff.onlyInB).toEqual([]);
		expect(result.diff.changed).toEqual([
			{
				key: "Widget",
				changes: { active: { old: false, new: true } }
			}
		]);
		expect(vi.mocked(request).mock.calls[0][0]).toContain("sysparm_limit=20");
		expect(vi.mocked(request).mock.calls[1][0]).toContain("sysparm_fields=name%2Cactive");
	});
});
