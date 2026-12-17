/**
 * removeWidgetFromPage tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	deleteTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { deleteTableRecord } from "../../services/index.js";
import {
	removeWidgetFromPageTool,
	handleRemoveWidgetFromPage
} from "./removeWidgetFromPage.js";

describe("removeWidgetFromPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(removeWidgetFromPageTool.name).toBe("remove_widget_from_page");
		});

		it("should require instance_sys_id", () => {
			expect(removeWidgetFromPageTool.inputSchema.required).toContain("instance_sys_id");
		});
	});

	describe("handleRemoveWidgetFromPage", () => {
		it("should call deleteTableRecord on sp_instance", async () => {
			(deleteTableRecord as Mock).mockResolvedValueOnce(undefined);

			const result = await handleRemoveWidgetFromPage({ instance_sys_id: "inst1" });

			expect(deleteTableRecord).toHaveBeenCalledWith("sp_instance", "inst1", false, undefined);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
			expect(parsed.message).toContain("inst1");
		});

		it("should handle errors gracefully", async () => {
			(deleteTableRecord as Mock).mockRejectedValueOnce(new Error("Delete failed"));

			const result = await handleRemoveWidgetFromPage({ instance_sys_id: "inst1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Delete failed");
		});
	});
});
