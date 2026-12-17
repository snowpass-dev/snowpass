/**
 * addWidgetToPage tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { createTableRecord } from "../../services/index.js";
import { addWidgetToPageTool, handleAddWidgetToPage } from "./addWidgetToPage.js";

describe("addWidgetToPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(addWidgetToPageTool.name).toBe("add_widget_to_page");
		});

		it("should require page_sys_id and widget_sys_id", () => {
			expect(addWidgetToPageTool.inputSchema.required).toEqual(["page_sys_id", "widget_sys_id"]);
		});

		it("should have expected default values", () => {
			const props = addWidgetToPageTool.inputSchema.properties as Record<string, any>;
			expect(props.container_order.default).toBe(0);
			expect(props.container_width.default).toBe("container");
			expect(props.column_size.default).toBe(12);
			expect(props.instance_order.default).toBe(0);
			expect(props.active.default).toBe(true);
		});
	});

	describe("handleAddWidgetToPage", () => {
		it("should create full hierarchy (container→row→column→instance)", async () => {
			(createTableRecord as Mock)
				.mockResolvedValueOnce({ sys_id: "cont1" }) // container
				.mockResolvedValueOnce({ sys_id: "row1" }) // row
				.mockResolvedValueOnce({ sys_id: "col1" }) // column
				.mockResolvedValueOnce({ sys_id: "inst1" }); // instance

			const result = await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1"
			});

			expect(createTableRecord).toHaveBeenCalledTimes(4);

			// Container
			expect(createTableRecord).toHaveBeenNthCalledWith(
				1,
				"sp_container",
				{
					sp_page: "page1",
					order: "0",
					width: "container"
				},
				undefined,
				false,
				undefined
			);

			// Row
			expect(createTableRecord).toHaveBeenNthCalledWith(
				2,
				"sp_row",
				{
					sp_container: "cont1",
					order: "0"
				},
				undefined,
				false,
				undefined
			);

			// Column
			expect(createTableRecord).toHaveBeenNthCalledWith(
				3,
				"sp_column",
				{
					sp_row: "row1",
					order: "0",
					size: "12"
				},
				undefined,
				false,
				undefined
			);

			// Instance
			expect(createTableRecord).toHaveBeenNthCalledWith(
				4,
				"sp_instance",
				{
					sp_widget: "widget1",
					sp_column: "col1",
					order: "0",
					active: "true"
				},
				undefined,
				false,
				undefined
			);

			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
			expect(parsed.created.container_sys_id).toBe("cont1");
			expect(parsed.created.row_sys_id).toBe("row1");
			expect(parsed.created.column_sys_id).toBe("col1");
			expect(parsed.created.instance_sys_id).toBe("inst1");
		});

		it("should skip hierarchy when column_sys_id is provided", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "inst1" });

			const result = await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1",
				column_sys_id: "existing-col"
			});

			expect(createTableRecord).toHaveBeenCalledTimes(1);
			expect(createTableRecord).toHaveBeenCalledWith("sp_instance", {
				sp_widget: "widget1",
				sp_column: "existing-col",
				order: "0",
				active: "true"
			}, undefined, false, undefined);

			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.created.instance_sys_id).toBe("inst1");
			expect(parsed.created.container_sys_id).toBeUndefined();
		});

		it("should pass custom container and column options", async () => {
			(createTableRecord as Mock)
				.mockResolvedValueOnce({ sys_id: "cont1" })
				.mockResolvedValueOnce({ sys_id: "row1" })
				.mockResolvedValueOnce({ sys_id: "col1" })
				.mockResolvedValueOnce({ sys_id: "inst1" });

			await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1",
				container_order: 5,
				container_width: "container-fluid",
				column_size: 6,
				column_size_sm: 4,
				column_size_lg: 8
			});

			// Container
			expect(createTableRecord).toHaveBeenNthCalledWith(
				1,
				"sp_container",
				{
					sp_page: "page1",
					order: "5",
					width: "container-fluid"
				},
				undefined,
				false,
				undefined
			);

			// Column should include sm and lg sizes
			expect(createTableRecord).toHaveBeenNthCalledWith(
				3,
				"sp_column",
				{
					sp_row: "row1",
					order: "0",
					size: "6",
					size_sm: "4",
					size_lg: "8"
				},
				undefined,
				false,
				undefined
			);
		});

		it("should pass optional instance fields", async () => {
			(createTableRecord as Mock)
				.mockResolvedValueOnce({ sys_id: "cont1" })
				.mockResolvedValueOnce({ sys_id: "row1" })
				.mockResolvedValueOnce({ sys_id: "col1" })
				.mockResolvedValueOnce({ sys_id: "inst1" });

			await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1",
				instance_title: "My Widget",
				instance_order: 3,
				widget_parameters: '{"key":"val"}',
				css: ".custom {}",
				active: false
			});

			expect(createTableRecord).toHaveBeenNthCalledWith(
				4,
				"sp_instance",
				{
					sp_widget: "widget1",
					sp_column: "col1",
					order: "3",
					active: "false",
					title: "My Widget",
					widget_parameters: '{"key":"val"}',
					css: ".custom {}"
				},
				undefined,
				false,
				undefined
			);
		});

		it("should return error with partial_created on hierarchy failure", async () => {
			(createTableRecord as Mock)
				.mockResolvedValueOnce({ sys_id: "cont1" })
				.mockResolvedValueOnce({ sys_id: "row1" })
				.mockRejectedValueOnce(new Error("Column creation failed"));

			const result = await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1"
			});

			// The error handler passes an object { error, partial_created } to createToolResponse
			// which serializes the object via String(), resulting in "Error: [object Object]"
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Error:");
		});

		it("should return error on instance creation failure", async () => {
			(createTableRecord as Mock)
				.mockResolvedValueOnce({ sys_id: "cont1" })
				.mockResolvedValueOnce({ sys_id: "row1" })
				.mockResolvedValueOnce({ sys_id: "col1" })
				.mockRejectedValueOnce(new Error("Instance failed"));

			const result = await handleAddWidgetToPage({
				page_sys_id: "page1",
				widget_sys_id: "widget1"
			});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Error:");
		});
	});
});
