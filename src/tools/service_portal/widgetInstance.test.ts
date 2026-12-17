/**
 * updateWidgetInstance and deactivateWidgetInstance tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	updateTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { updateTableRecord } from "../../services/index.js";
import {
	updateWidgetInstanceTool,
	handleUpdateWidgetInstance
} from "./updateWidgetInstance.js";
import {
	deactivateWidgetInstanceTool,
	handleDeactivateWidgetInstance
} from "./deactivateWidgetInstance.js";

describe("updateWidgetInstance tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(updateWidgetInstanceTool.name).toBe("update_widget_instance");
		});

		it("should require sys_id and data", () => {
			expect(updateWidgetInstanceTool.inputSchema.required).toEqual(["sys_id", "data"]);
		});
	});

	describe("handleUpdateWidgetInstance", () => {
		it("should call updateTableRecord on sp_instance", async () => {
			(updateTableRecord as Mock).mockResolvedValueOnce({ sys_id: "inst1", title: "New Title" });

			const result = await handleUpdateWidgetInstance({
				sys_id: "inst1",
				data: { title: "New Title", order: "2" }
			});

			expect(updateTableRecord).toHaveBeenCalledWith(
				"sp_instance",
				"inst1",
				{
					title: "New Title",
					order: "2"
				},
				false,
				undefined
			);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
		});

		it("should handle errors gracefully", async () => {
			(updateTableRecord as Mock).mockRejectedValueOnce(new Error("Update failed"));

			const result = await handleUpdateWidgetInstance({ sys_id: "inst1", data: {} });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Update failed");
		});
	});
});

describe("deactivateWidgetInstance tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(deactivateWidgetInstanceTool.name).toBe("deactivate_widget_instance");
		});

		it("should require sys_id", () => {
			expect(deactivateWidgetInstanceTool.inputSchema.required).toContain("sys_id");
		});
	});

	describe("handleDeactivateWidgetInstance", () => {
		it("should call updateTableRecord with active=false", async () => {
			(updateTableRecord as Mock).mockResolvedValueOnce({ sys_id: "inst1", active: "false" });

			const result = await handleDeactivateWidgetInstance({ sys_id: "inst1" });

			expect(updateTableRecord).toHaveBeenCalledWith(
				"sp_instance",
				"inst1",
				{ active: "false" },
				false,
				undefined
			);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
			expect(parsed.message).toContain("inst1");
			expect(parsed.message).toContain("deactivated");
		});

		it("should handle errors gracefully", async () => {
			(updateTableRecord as Mock).mockRejectedValueOnce(new Error("Deactivate failed"));

			const result = await handleDeactivateWidgetInstance({ sys_id: "inst1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Deactivate failed");
		});
	});
});
