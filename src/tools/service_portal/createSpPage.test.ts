/**
 * createSpPage tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { createTableRecord } from "../../services/index.js";
import { createSpPageTool, handleCreateSpPage } from "./createSpPage.js";

describe("createSpPage tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(createSpPageTool.name).toBe("create_sp_page");
		});

		it("should require id and title", () => {
			expect(createSpPageTool.inputSchema.required).toEqual(["id", "title"]);
		});
	});

	describe("handleCreateSpPage", () => {
		it("should create page with required fields", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			const result = await handleCreateSpPage({ id: "my-page", title: "My Page" });

			expect(createTableRecord).toHaveBeenCalledWith("sp_page", {
				id: "my-page",
				title: "My Page"
			}, undefined, false, undefined);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
		});

		it("should pass optional fields", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpPage({
				id: "test",
				title: "Test",
				short_description: "A test page",
				css: ".page {}",
				category: "testing",
				roles: "admin"
			});

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1]).toMatchObject({
				id: "test",
				title: "Test",
				short_description: "A test page",
				css: ".page {}",
				category: "testing",
				roles: "admin"
			});
		});

		it("should convert boolean public to string", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpPage({ id: "test", title: "Test", public: true });

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1].public).toBe("true");
		});

		it("should convert boolean draft to string", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpPage({ id: "test", title: "Test", draft: true });

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1].draft).toBe("true");
		});

		it("should convert both booleans simultaneously", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpPage({ id: "test", title: "Test", public: false, draft: false });

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1].public).toBe("false");
			expect(call[1].draft).toBe("false");
		});

		it("should remove undefined values", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpPage({ id: "test", title: "Test" });

			const call = (createTableRecord as Mock).mock.calls[0];
			const data = call[1];
			for (const key of Object.keys(data)) {
				expect(data[key]).not.toBeUndefined();
			}
		});

		it("should handle errors gracefully", async () => {
			(createTableRecord as Mock).mockRejectedValueOnce(new Error("Create failed"));

			const result = await handleCreateSpPage({ id: "test", title: "Test" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Create failed");
		});
	});
});
