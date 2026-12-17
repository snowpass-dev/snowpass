import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("../../services/instance/compareInstanceData.js", () => ({
	compareInstanceData: vi.fn()
}));

import { compareInstanceData } from "../../services/instance/compareInstanceData.js";
import { normalizePagination } from "@utils/pagination.js";
import { compareInstanceDataTool, handleCompareInstanceData } from "./compareInstanceData.js";

function result(overrides: Record<string, unknown> = {}) {
	return {
		diff: {
			onlyInA: [{ sys_id: "a-only", name: "A" }],
			onlyInB: [{ sys_id: "b-only", name: "B" }],
			changed: [
				{
					key: "same",
					changes: { active: { old: false, new: true } }
				}
			],
			counts: { onlyInA: 1, onlyInB: 1, changed: 1 },
			...overrides
		},
		page: normalizePagination({ limit: 20 }),
		matchBy: "sys_id"
	};
}

function payload(response: Awaited<ReturnType<typeof handleCompareInstanceData>>) {
	return JSON.parse(response.content[0].text);
}

describe("compare_instance_data tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(compareInstanceData).mockResolvedValue(result() as never);
	});

	it("defines the comparison inputs and defaults", () => {
		expect(compareInstanceDataTool.name).toBe("compare_instance_data");
		expect(compareInstanceDataTool.inputSchema.required).toEqual([
			"instanceUrlA",
			"instanceUrlB",
			"table"
		]);
		const properties = compareInstanceDataTool.inputSchema.properties as Record<string, unknown>;
		expect((properties.match_by as { default?: string }).default).toBe("sys_id");
		expect((properties.limit as { default?: number }).default).toBe(20);
	});

	it("returns verdict arrays and a counts summary for config-table comparisons", async () => {
		const response = await handleCompareInstanceData({
			instanceUrlA: "https://dev.example.test/",
			instanceUrlB: "https://prod.example.test/",
			table: "sys_properties",
			query: "nameLIKEpolicy"
		});

		expect(compareInstanceData).toHaveBeenCalledWith(
			expect.objectContaining({
				instanceUrlA: "https://dev.example.test",
				instanceUrlB: "https://prod.example.test",
				table: "sys_properties",
				match_by: "sys_id"
			})
		);
		expect(payload(response)).toMatchObject({
			onlyInA: [{ sys_id: "a-only" }],
			onlyInB: [{ sys_id: "b-only" }],
			changed: [{ key: "same", changes: { active: { old: false, new: true } } }],
			counts: { onlyInA: 1, onlyInB: 1, changed: 1 },
			meta: { offset: 0, limit: 20 }
		});
	});

	it("keeps complete counts when the handler response is size-guarded", async () => {
		const records = Array.from({ length: 20 }, (_, index) => ({
			sys_id: `a-${index}`,
			value: "x".repeat(2_000)
		}));
		vi.mocked(compareInstanceData).mockResolvedValue({
			diff: {
				onlyInA: records,
				onlyInB: [],
				changed: [],
				counts: { onlyInA: 20, onlyInB: 0, changed: 0 }
			},
			page: normalizePagination({ limit: 20 }),
			matchBy: "sys_id"
		} as never);

		const response = await handleCompareInstanceData({
			instanceUrlA: "https://dev.example.test",
			instanceUrlB: "https://prod.example.test",
			table: "incident"
		});
		const body = payload(response);

		expect(body.counts).toEqual({ onlyInA: 20, onlyInB: 0, changed: 0 });
		expect(body.onlyInA.length).toBeLessThan(20);
		expect(body.meta.notes.join(" ")).toContain("smaller `limit`");
	});

	it("returns a structured error without fetching when a URL is invalid", async () => {
		const response = await handleCompareInstanceData({
			instanceUrlA: "not-a-url",
			instanceUrlB: "https://prod.example.test",
			table: "incident"
		});

		expect(response.isError).toBe(true);
		expect(response.content[0].text).toContain("Invalid instanceUrlA");
		expect(compareInstanceData).not.toHaveBeenCalled();
	});
});
