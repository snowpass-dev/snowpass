/**
 * updateSpWidget and deleteSpWidget tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	updateTableRecord: vi.fn(),
	deleteTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { updateTableRecord, deleteTableRecord } from "../../services/index.js";
import { updateSpWidgetTool, handleUpdateSpWidget } from "./updateSpWidget.js";
import { deleteSpWidgetTool, handleDeleteSpWidget } from "./deleteSpWidget.js";

describe("updateSpWidget tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(updateSpWidgetTool.name).toBe("update_sp_widget");
		});

		it("should require sys_id and data", () => {
			expect(updateSpWidgetTool.inputSchema.required).toEqual(["sys_id", "data"]);
		});
	});

	describe("handleUpdateSpWidget", () => {
		it("should call updateTableRecord with correct params", async () => {
			(updateTableRecord as Mock).mockResolvedValueOnce({ sys_id: "w1", name: "Updated" });

			const result = await handleUpdateSpWidget({
				sys_id: "w1",
				data: { name: "Updated", css: ".new {}" }
			});

			expect(updateTableRecord).toHaveBeenCalledWith(
				"sp_widget",
				"w1",
				{
					name: "Updated",
					css: ".new {}"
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

			const result = await handleUpdateSpWidget({ sys_id: "w1", data: {} });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Update failed");
		});
	});
});

describe("deleteSpWidget tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(deleteSpWidgetTool.name).toBe("delete_sp_widget");
		});

		it("should require sys_id", () => {
			expect(deleteSpWidgetTool.inputSchema.required).toContain("sys_id");
		});
	});

	describe("handleDeleteSpWidget", () => {
		it("should call deleteTableRecord with correct params", async () => {
			(deleteTableRecord as Mock).mockResolvedValueOnce(undefined);

			const result = await handleDeleteSpWidget({ sys_id: "w1" });

			expect(deleteTableRecord).toHaveBeenCalledWith("sp_widget", "w1", false, undefined);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
			expect(parsed.message).toContain("w1");
		});

		it("should handle errors gracefully", async () => {
			(deleteTableRecord as Mock).mockRejectedValueOnce(new Error("Delete failed"));

			const result = await handleDeleteSpWidget({ sys_id: "w1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Delete failed");
		});
	});
});
