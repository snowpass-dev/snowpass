/**
 * getPageLayout tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { getTableRecords } from "../../services/index.js";
import { getPageLayoutTool, handleGetPageLayout } from "./getPageLayout.js";

describe("getPageLayout tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(getPageLayoutTool.name).toBe("get_page_layout");
		});

		it("should require page_sys_id", () => {
			expect(getPageLayoutTool.inputSchema.required).toContain("page_sys_id");
		});

		it("should have include_widget_details with default false", () => {
			const props = getPageLayoutTool.inputSchema.properties as Record<string, any>;
			expect(props.include_widget_details.default).toBe(false);
		});
	});

	describe("handleGetPageLayout", () => {
		it("should return empty containers message when page has no containers", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([]);

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers).toEqual([]);
			expect(parsed.message).toContain("no containers");
		});

		it("should return empty containers when null is returned", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(null);

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers).toEqual([]);
		});

		it("should build full hierarchy tree", async () => {
			// Containers
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			// Rows
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			// Columns
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: "row1", order: "0", size: "12" }
			]);
			// Instances
			(getTableRecords as Mock).mockResolvedValueOnce([
				{
					sys_id: "inst1",
					sp_column: "col1",
					sp_widget: "w1",
					title: "My Widget",
					order: "0",
					active: "true"
				}
			]);

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers).toHaveLength(1);
			expect(parsed.containers[0].rows).toHaveLength(1);
			expect(parsed.containers[0].rows[0].columns).toHaveLength(1);
			expect(parsed.containers[0].rows[0].columns[0].instances).toHaveLength(1);
			expect(parsed.containers[0].rows[0].columns[0].instances[0].sys_id).toBe("inst1");
		});

		it("should sort by order at each level", async () => {
			// Containers (out of order)
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont2", order: "1", width: "container" },
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			// Rows
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row2", sp_container: "cont1", order: "1" },
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			// Columns
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: "row1", order: "0", size: "6" },
				{ sys_id: "col2", sp_row: "row1", order: "1", size: "6" }
			]);
			// Instances
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "inst2", sp_column: "col1", sp_widget: "w2", order: "1", active: "true" },
				{ sys_id: "inst1", sp_column: "col1", sp_widget: "w1", order: "0", active: "true" }
			]);

			const result = await handleGetPageLayout({ page_sys_id: "page1" });
			const parsed = JSON.parse(result.content[0].text);

			// Containers sorted
			expect(parsed.containers[0].sys_id).toBe("cont1");
			expect(parsed.containers[1].sys_id).toBe("cont2");

			// Rows sorted
			expect(parsed.containers[0].rows[0].sys_id).toBe("row1");
			expect(parsed.containers[0].rows[1].sys_id).toBe("row2");

			// Instances sorted
			const instances = parsed.containers[0].rows[0].columns[0].instances;
			expect(instances[0].sys_id).toBe("inst1");
			expect(instances[1].sys_id).toBe("inst2");
		});

		it("should handle reference objects for sp_column and sp_widget", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: { value: "cont1", display_value: "Container 1" }, order: "0" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: { value: "row1", display_value: "Row 1" }, order: "0", size: "12" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{
					sys_id: "inst1",
					sp_column: { value: "col1", display_value: "Column 1" },
					sp_widget: { value: "w1", display_value: "Widget 1" },
					title: "Test",
					order: "0",
					active: "true"
				}
			]);

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers[0].rows[0].columns[0].instances).toHaveLength(1);
		});

		it("should fetch widget details when include_widget_details is true", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: "row1", order: "0", size: "12" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "inst1", sp_column: "col1", sp_widget: "w1", order: "0", active: "true" }
			]);
			// Widget details fetch
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "w1", name: "Cool Clock", id: "widget-cool-clock", description: "A clock", category: "Time" }
			]);

			const result = await handleGetPageLayout({
				page_sys_id: "page1",
				include_widget_details: true
			});

			expect(getTableRecords).toHaveBeenCalledTimes(5);
			const parsed = JSON.parse(result.content[0].text);
			const instance = parsed.containers[0].rows[0].columns[0].instances[0];
			expect(instance.widget).toBeDefined();
			expect(instance.widget.name).toBe("Cool Clock");
		});

		it("should handle widget reference objects when fetching details", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: "row1", order: "0", size: "12" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{
					sys_id: "inst1",
					sp_column: "col1",
					sp_widget: { value: "w1", display_value: "Widget" },
					order: "0",
					active: "true"
				}
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "w1", name: "Cool Clock", id: "widget-cool-clock" }
			]);

			const result = await handleGetPageLayout({
				page_sys_id: "page1",
				include_widget_details: true
			});

			// Should extract widget ID from reference object
			expect(getTableRecords).toHaveBeenNthCalledWith(
				5,
				"sp_widget",
				{
					sysparm_query: "sys_idINw1",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers[0].rows[0].columns[0].instances[0].widget.name).toBe("Cool Clock");
		});

		it("should not fetch widget details when include_widget_details is false", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "col1", sp_row: "row1", order: "0", size: "12" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "inst1", sp_column: "col1", sp_widget: "w1", order: "0", active: "true" }
			]);

			await handleGetPageLayout({ page_sys_id: "page1" });

			expect(getTableRecords).toHaveBeenCalledTimes(4);
		});

		it("should skip column fetch when no rows exist", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([]); // no rows

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(getTableRecords).toHaveBeenCalledTimes(2);
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers[0].rows).toEqual([]);
		});

		it("should skip instance fetch when no columns exist", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "cont1", order: "0", width: "container" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ sys_id: "row1", sp_container: "cont1", order: "0" }
			]);
			(getTableRecords as Mock).mockResolvedValueOnce([]); // no columns

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(getTableRecords).toHaveBeenCalledTimes(3);
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.containers[0].rows[0].columns).toEqual([]);
		});

		it("should handle errors gracefully", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce(new Error("API error"));

			const result = await handleGetPageLayout({ page_sys_id: "page1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("API error");
		});
	});
});
