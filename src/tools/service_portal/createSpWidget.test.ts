/**
 * createSpWidget tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }
}));

import { createTableRecord } from "../../services/index.js";
import { createSpWidgetTool, handleCreateSpWidget } from "./createSpWidget.js";

describe("createSpWidget tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have correct name", () => {
			expect(createSpWidgetTool.name).toBe("create_sp_widget");
		});

		it("should require name", () => {
			expect(createSpWidgetTool.inputSchema.required).toContain("name");
		});

		it("should have controller_as default of 'c'", () => {
			const props = createSpWidgetTool.inputSchema.properties as Record<string, any>;
			expect(props.controller_as.default).toBe("c");
		});

		it("should have data_table default of 'sp_instance'", () => {
			const props = createSpWidgetTool.inputSchema.properties as Record<string, any>;
			expect(props.data_table.default).toBe("sp_instance");
		});
	});

	describe("handleCreateSpWidget", () => {
		it("should create widget with defaults", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1", name: "My Widget" });

			const result = await handleCreateSpWidget({ name: "My Widget" });

			expect(createTableRecord).toHaveBeenCalledWith("sp_widget", {
				name: "My Widget",
				controller_as: "c",
				data_table: "sp_instance"
			}, undefined, false, undefined);
			expect(result.isError).toBeUndefined();
			const parsed = JSON.parse(result.content[0].text);
			expect(parsed.success).toBe(true);
		});

		it("should pass all optional fields", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpWidget({
				name: "Test",
				id: "test-widget",
				template: "<div>hi</div>",
				css: ".test {}",
				client_script: "function() {}",
				script: "server code",
				link: "link fn",
				description: "desc",
				category: "cat1"
			});

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1]).toMatchObject({
				name: "Test",
				id: "test-widget",
				template: "<div>hi</div>",
				css: ".test {}",
				client_script: "function() {}",
				script: "server code",
				link: "link fn",
				description: "desc",
				category: "cat1"
			});
		});

		it("should convert boolean public to string", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpWidget({ name: "Test", public: true });

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1].public).toBe("true");
		});

		it("should convert false public to string", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpWidget({ name: "Test", public: false });

			const call = (createTableRecord as Mock).mock.calls[0];
			expect(call[1].public).toBe("false");
		});

		it("should remove undefined values from record data", async () => {
			(createTableRecord as Mock).mockResolvedValueOnce({ sys_id: "new1" });

			await handleCreateSpWidget({ name: "Test" });

			const call = (createTableRecord as Mock).mock.calls[0];
			const data = call[1];
			for (const key of Object.keys(data)) {
				expect(data[key]).not.toBeUndefined();
			}
		});

		it("should handle errors gracefully", async () => {
			(createTableRecord as Mock).mockRejectedValueOnce(new Error("Create failed"));

			const result = await handleCreateSpWidget({ name: "Test" });

			expect(result.isError).toBe(true);
			expect(result.content[0].text).toContain("Create failed");
		});
	});
});
