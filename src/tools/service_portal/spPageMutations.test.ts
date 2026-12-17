/**
 * updateSpPage and deleteSpPage tool unit tests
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
import { updateSpPageTool, handleUpdateSpPage } from "./updateSpPage.js";
import { deleteSpPageTool, handleDeleteSpPage } from "./deleteSpPage.js";

describe("updateSpPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(updateSpPageTool.name).toBe("update_sp_page");
		});

		it("should require sys_id and data", () => {
			expect(updateSpPageTool.inputSchema.required).toEqual(["sys_id", "data"]);
		});
	});

	describe("handleUpdateSpPage", () => {
		it("should call updateTableRecord with correct params", async () => {
			(updateTableRecord as Mock).mockResolvedValueOnce({ sys_id: "p1", title: "Updated" });

			const result = await handleUpdateSpPage({
				sys_id: "p1",
				data: { title: "Updated", css: ".new {}" }
			});

			expect(updateTableRecord).toHaveBeenCalledWith(
				"sp_page",
				"p1",
				{
					title: "Updated",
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

			const result = await handleUpdateSpPage({ sys_id: "p1", data: {} });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Update failed");
		});
	});
});

describe("deleteSpPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(deleteSpPageTool.name).toBe("delete_sp_page");
		});

		it("should require sys_id", () => {
			expect(deleteSpPageTool.inputSchema.required).toContain("sys_id");
		});
	});

	describe("handleDeleteSpPage", () => {
		it("should call deleteTableRecord with correct params", async () => {
			(deleteTableRecord as Mock).mockResolvedValueOnce(undefined);

			const result = await handleDeleteSpPage({ sys_id: "p1" });

			expect(deleteTableRecord).toHaveBeenCalledWith("sp_page", "p1", false, undefined);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
			expect(parsed.message).toContain("p1");
		});

		it("should handle errors gracefully", async () => {
			(deleteTableRecord as Mock).mockRejectedValueOnce(new Error("Delete failed"));

			const result = await handleDeleteSpPage({ sys_id: "p1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Delete failed");
		});
	});
});
