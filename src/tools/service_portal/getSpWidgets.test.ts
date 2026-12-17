/**
 * getSpWidgets tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { getTableRecords } from "../../services/index.js";
import { getSpWidgetsTool, handleGetSpWidgets } from "./getSpWidgets.js";

const mockWidgets = [
	{ sys_id: "w1", name: "Cool Clock", id: "widget-cool-clock", description: "A clock", category: "Time" },
	{ sys_id: "w2", name: "Simple List", id: "widget-simple-list", description: "A list", category: "Data" }
];

describe("getSpWidgets tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(getSpWidgetsTool.name).toBe("get_sp_widgets");
		});

		it("should have a description", () => {
			expect(getSpWidgetsTool.description).toBeDefined();
		});

		it("should define query, limit, name, category, fields properties", () => {
			const props = getSpWidgetsTool.inputSchema.properties as Record<string, any>;
			expect(props.query).toBeDefined();
			expect(props.limit).toBeDefined();
			expect(props.name).toBeDefined();
			expect(props.category).toBeDefined();
			expect(props.fields).toBeDefined();
		});

		it("should have default limit of 20", () => {
			const props = getSpWidgetsTool.inputSchema.properties as Record<string, any>;
			expect(props.limit.default).toBe(20);
		});
	});

	describe("handleGetSpWidgets", () => {
		it("should call getTableRecords with default params", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			const result = await handleGetSpWidgets({});

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "20",
					sysparm_offset: "0",
					sysparm_query: "ORDERBYsys_id",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
			expect(result.content[0].type).toBe("text");
			expect(result.isError).toBeUndefined();
		});

		it("should build name query with LIKE operator", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			await handleGetSpWidgets({ name: "Clock" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "20",
					sysparm_offset: "0",
					sysparm_query: "nameLIKEClock^ORDERBYsys_id",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
		});

		it("should build category query with exact match", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			await handleGetSpWidgets({ category: "Time" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "20",
					sysparm_offset: "0",
					sysparm_query: "category=Time^ORDERBYsys_id",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
		});

		it("should combine multiple query parts with ^", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			await handleGetSpWidgets({ query: "active=true", name: "Clock", category: "Time" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "20",
					sysparm_offset: "0",
					sysparm_query: "active=true^nameLIKEClock^category=Time^ORDERBYsys_id",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
		});

		it("should respect custom limit", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			await handleGetSpWidgets({ limit: 5 });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "5",
					sysparm_offset: "0",
					sysparm_query: "ORDERBYsys_id",
					sysparm_fields: "sys_id,name,id,description,category"
				},
				false,
				undefined
			);
		});

		it("should use custom fields when provided", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockWidgets);

			await handleGetSpWidgets({ fields: "sys_id,name,template" });

			expect(getTableRecords).toHaveBeenCalledWith(
				"sp_widget",
				{
					sysparm_limit: "20",
					sysparm_offset: "0",
					sysparm_query: "ORDERBYsys_id",
					sysparm_fields: "sys_id,name,template"
				},
				false,
				undefined
			);
		});

		it("should handle errors gracefully", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce(new Error("Network error"));

			const result = await handleGetSpWidgets({});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Network error");
		});

		it("should handle non-Error thrown values", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce("string error");

			const result = await handleGetSpWidgets({});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("string error");
		});
	});
});
