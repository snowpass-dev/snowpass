/**
 * getSpPages tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { getTableRecords } from "../../services/index.js";
import { getSpPagesTool, handleGetSpPages } from "./getSpPages.js";

const mockPages = [
	{ sys_id: "p1", id: "index", title: "Home", short_description: "Home page", category: "" },
	{ sys_id: "p2", id: "kb_home", title: "Knowledge", short_description: "KB", category: "kb" }
];

describe("getSpPages tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(getSpPagesTool.name).toBe("get_sp_pages");
		});

		it("should define query, limit, title, category, fields properties", () => {
			const props = getSpPagesTool.inputSchema.properties as Record<string, any>;
			expect(props.query).toBeDefined();
			expect(props.limit).toBeDefined();
			expect(props.title).toBeDefined();
			expect(props.category).toBeDefined();
			expect(props.fields).toBeDefined();
		});

		it("should have default limit of 20", () => {
			const props = getSpPagesTool.inputSchema.properties as Record<string, any>;
			expect(props.limit.default).toBe(20);
		});
	});

	describe("handleGetSpPages", () => {
		it("should call getTableRecords with default params", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			const result = await handleGetSpPages({});

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "20",
				sysparm_offset: "0",
				sysparm_query: "ORDERBYsys_id",
				sysparm_fields: "sys_id,id,title,short_description,category"
			}, false, undefined);
			expect(result.isError).toBeUndefined();
		});

		it("should build title query with LIKE operator", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			await handleGetSpPages({ title: "Home" });

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "20",
				sysparm_offset: "0",
				sysparm_query: "titleLIKEHome^ORDERBYsys_id",
				sysparm_fields: "sys_id,id,title,short_description,category"
			}, false, undefined);
		});

		it("should build category query with exact match", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			await handleGetSpPages({ category: "kb" });

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "20",
				sysparm_offset: "0",
				sysparm_query: "category=kb^ORDERBYsys_id",
				sysparm_fields: "sys_id,id,title,short_description,category"
			}, false, undefined);
		});

		it("should combine multiple query parts with ^", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			await handleGetSpPages({ query: "active=true", title: "Home", category: "main" });

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "20",
				sysparm_offset: "0",
				sysparm_query: "active=true^titleLIKEHome^category=main^ORDERBYsys_id",
				sysparm_fields: "sys_id,id,title,short_description,category"
			}, false, undefined);
		});

		it("should respect custom limit", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			await handleGetSpPages({ limit: 10 });

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "10",
				sysparm_offset: "0",
				sysparm_query: "ORDERBYsys_id",
				sysparm_fields: "sys_id,id,title,short_description,category"
			}, false, undefined);
		});

		it("should use custom fields when provided", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce(mockPages);

			await handleGetSpPages({ fields: "sys_id,title,css" });

			expect(getTableRecords).toHaveBeenCalledWith("sp_page", {
				sysparm_limit: "20",
				sysparm_offset: "0",
				sysparm_query: "ORDERBYsys_id",
				sysparm_fields: "sys_id,title,css"
			}, false, undefined);
		});

		it("should handle errors gracefully", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce(new Error("Network error"));

			const result = await handleGetSpPages({});

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Network error");
		});
	});
});
