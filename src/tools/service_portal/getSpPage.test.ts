/**
 * getSpPage tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { getTableRecords, getTableRecord } from "../../services/index.js";
import { getSpPageTool, handleGetSpPage } from "./getSpPage.js";

const mockPage = { sys_id: "p1", id: "index", title: "Home" };

describe("getSpPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(getSpPageTool.name).toBe("get_sp_page");
		});

		it("should define sys_id and page_id properties", () => {
			const props = getSpPageTool.inputSchema.properties as Record<string, any>;
			expect(props.sys_id).toBeDefined();
			expect(props.page_id).toBeDefined();
		});
	});

	describe("handleGetSpPage", () => {
		it("should return error when no params provided", async () => {
			const result = await handleGetSpPage({});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Must provide either sys_id or page_id");
		});

		it("should lookup by sys_id using getTableRecord", async () => {
			(getTableRecord as Mock).mockResolvedValueOnce(mockPage);

			const result = await handleGetSpPage({ sys_id: "p1" });

			expect(getTableRecord).toHaveBeenCalledWith("sp_page", "p1", undefined, false, undefined);
			expect(result.isError).toBeUndefined();
			expect(result.content[0].text).toContain("Home");
		});

		it("should lookup by page_id using getTableRecords", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [mockPage] });

			const result = await handleGetSpPage({ page_id: "index" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_page",
				{ sysparm_query: "id=index", sysparm_limit: "1" },
				true, undefined);
			expect(result.isError).toBeUndefined();
		});

		it("should return error when page_id lookup finds nothing", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			const result = await handleGetSpPage({ page_id: "nonexistent" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Page not found");
			expect(result.content[0].text).toContain("page_id");
		});

		it("should handle null result array", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: null });

			const result = await handleGetSpPage({ page_id: "test" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Page not found");
		});

		it("should handle errors gracefully", async () => {
			(getTableRecord as Mock).mockRejectedValueOnce(new Error("API error"));

			const result = await handleGetSpPage({ sys_id: "p1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("API error");
		});
	});
});
