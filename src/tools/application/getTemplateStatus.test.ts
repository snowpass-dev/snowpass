/**
 * getTemplateStatus tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock services
vi.mock("../../services/index.js", () => ({
	getTemplateStatus: vi.fn()
}));

// Mock logger
vi.mock("../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Mock toolHelpers
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		}
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

// Import after mocks are set up
import { getTemplateStatus } from "../../services/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { getTemplateStatusTool, handleGetTemplateStatus } from "./getTemplateStatus.js";

describe("getTemplateStatus tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getTemplateStatusTool definition", () => {
		it("should have the correct name", () => {
			expect(getTemplateStatusTool.name).toBe("get_template_status");
		});

		it("should have a description", () => {
			expect(getTemplateStatusTool.description).toBeDefined();
		});

		it("should require templateInstanceId", () => {
			expect(getTemplateStatusTool.inputSchema.required).toContain("templateInstanceId");
		});
	});

	describe("handleGetTemplateStatus", () => {
		it("should return status successfully", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				status: "complete",
				outputs: []
			});

			await handleGetTemplateStatus({ templateInstanceId: "instance_123" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					status: "complete"
				})
			);
		});

		it("should call getTemplateStatus with instance ID", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				status: "running",
				outputs: []
			});

			await handleGetTemplateStatus({ templateInstanceId: "my_instance_456" });

			expect(getTemplateStatus).toHaveBeenCalledWith("my_instance_456", false, undefined);
		});

		it("should process outputs array to object", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				status: "complete",
				outputs: [
					{ name: "app_sys_id", value: "abc123" },
					{ name: "scope", value: "x_snc_myapp" }
				]
			});

			await handleGetTemplateStatus({ templateInstanceId: "instance_123" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					outputs: {
						app_sys_id: "abc123",
						scope: "x_snc_myapp"
					}
				})
			);
		});

		it("should handle wrapped result format", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				result: {
					status: "pending",
					outputs: [{ name: "key", value: "value" }]
				}
			});

			await handleGetTemplateStatus({ templateInstanceId: "instance_789" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					status: "pending",
					outputs: { key: "value" }
				})
			);
		});

		it("should handle empty outputs", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				status: "running",
				outputs: []
			});

			await handleGetTemplateStatus({ templateInstanceId: "instance_123" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					outputs: {}
				})
			);
		});

		it("should handle undefined outputs", async () => {
			(getTemplateStatus as Mock).mockResolvedValueOnce({
				status: "running"
			});

			await handleGetTemplateStatus({ templateInstanceId: "instance_123" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					outputs: {}
				})
			);
		});

		it("should handle different status values", async () => {
			const statuses = ["pending", "running", "complete", "failed"];

			for (const status of statuses) {
				vi.clearAllMocks();
				(getTemplateStatus as Mock).mockResolvedValueOnce({ status, outputs: [] });

				await handleGetTemplateStatus({ templateInstanceId: "instance" });

				expect(createToolResponse).toHaveBeenCalledWith(
					expect.objectContaining({ status })
				);
			}
		});

		it("should handle API errors gracefully", async () => {
			(getTemplateStatus as Mock).mockRejectedValueOnce(
				new Error("Template instance not found")
			);

			await handleGetTemplateStatus({ templateInstanceId: "invalid_id" });

			expect(createToolResponse).toHaveBeenCalledWith(null, "Template instance not found");
		});
	});
});
