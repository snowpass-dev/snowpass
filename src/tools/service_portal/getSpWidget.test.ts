/**
 * getSpWidget tool unit tests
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
import { getSpWidgetTool, handleGetSpWidget } from "./getSpWidget.js";

const mockWidget = { sys_id: "w1", name: "Cool Clock", id: "widget-cool-clock" };

describe("getSpWidget tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(getSpWidgetTool.name).toBe("get_sp_widget");
		});

		it("should define sys_id, widget_id, name properties", () => {
			const props = getSpWidgetTool.inputSchema.properties as Record<string, any>;
			expect(props.sys_id).toBeDefined();
			expect(props.widget_id).toBeDefined();
			expect(props.name).toBeDefined();
		});
	});

	describe("handleGetSpWidget", () => {
		it("should return error when no params provided", async () => {
			const result = await handleGetSpWidget({});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Must provide at least one of");
		});

		it("should lookup by sys_id using getTableRecord", async () => {
			(getTableRecord as Mock).mockResolvedValueOnce(mockWidget);

			const result = await handleGetSpWidget({ sys_id: "w1" });

			expect(getTableRecord).toHaveBeenCalledWith(
				"sp_widget",
				"w1",
				undefined,
				false,
				undefined
			);
			expect(result.isError).toBeUndefined();
			expect(result.content[0].text).toContain("Cool Clock");
		});

		it("should lookup by widget_id using getTableRecords", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [mockWidget] });

			const result = await handleGetSpWidget({ widget_id: "widget-cool-clock" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{ sysparm_query: "id=widget-cool-clock", sysparm_limit: "1" },
				true,
				undefined
			);
			expect(result.isError).toBeUndefined();
		});

		it("should lookup by name using getTableRecords", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [mockWidget] });

			const result = await handleGetSpWidget({ name: "Cool Clock" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{ sysparm_query: "name=Cool Clock", sysparm_limit: "1" },
				true,
				undefined
			);
			expect(result.isError).toBeUndefined();
		});

		it("should return error when widget_id lookup finds nothing", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			const result = await handleGetSpWidget({ widget_id: "nonexistent" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Widget not found");
			expect(result.content[0].text).toContain("widget_id");
		});

		it("should return error when name lookup finds nothing", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: [] });

			const result = await handleGetSpWidget({ name: "nonexistent" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Widget not found");
			expect(result.content[0].text).toContain("name");
		});

		it("should handle null result array", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce({ result: null });

			const result = await handleGetSpWidget({ widget_id: "test" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Widget not found");
		});

		it("should handle errors gracefully", async () => {
			(getTableRecord as Mock).mockRejectedValueOnce(new Error("API failure"));

			const result = await handleGetSpWidget({ sys_id: "w1" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("API failure");
		});
	});
});
