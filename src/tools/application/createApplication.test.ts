/**
 * createApplication tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock services
vi.mock("../../services/template/index.js", () => ({
	createApplication: vi.fn()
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
import { createApplication } from "../../services/template/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { createApplicationTool, handleCreateApplication } from "./createApplication.js";

describe("createApplication tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("createApplicationTool definition", () => {
		it("should have the correct name", () => {
			expect(createApplicationTool.name).toBe("create_application");
		});

		it("should have a description", () => {
			expect(createApplicationTool.description).toBeDefined();
		});

		it("should require applicationName", () => {
			expect(createApplicationTool.inputSchema.required).toContain("applicationName");
		});

		it("should have optional templateSysId parameter", () => {
			const props = createApplicationTool.inputSchema.properties as Record<string, any>;
			expect(props.templateSysId).toBeDefined();
			expect(props.templateSysId.nullable).toBe(true);
		});

		it("should have optional roles parameter", () => {
			const props = createApplicationTool.inputSchema.properties as Record<string, any>;
			expect(props.roles).toBeDefined();
			expect(props.roles.nullable).toBe(true);
			expect(props.roles.type).toBe("array");
		});

		it("should have optional scope parameter with enum", () => {
			const props = createApplicationTool.inputSchema.properties as Record<string, any>;
			expect(props.scope).toBeDefined();
			expect(props.scope.enum).toContain("scoped");
			expect(props.scope.enum).toContain("global");
		});
	});

	describe("handleCreateApplication", () => {
		it("should create application successfully", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_sys_id_123");

			await handleCreateApplication({ applicationName: "My App" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					tracker_id: "tracker_sys_id_123"
				})
			);
		});

		it("should use default template when not specified", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({ applicationName: "Test App" });

			expect(createApplication).toHaveBeenCalledWith(
				"5b4039a277a3311000381995ba5a99c4", // Default template
				"Test App",
				expect.any(Array),
				expect.any(String),
				expect.any(String), false, undefined);
		});

		it("should use custom template when provided", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_456");

			await handleCreateApplication({
				applicationName: "Custom App",
				templateSysId: "custom_template_id"
			});

			expect(createApplication).toHaveBeenCalledWith(
				"custom_template_id",
				"Custom App",
				expect.any(Array),
				expect.any(String),
				expect.any(String), false, undefined);
		});

		it("should use default roles when not specified", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({ applicationName: "App" });

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"App",
				expect.arrayContaining([
					expect.objectContaining({ name: "admin" }),
					expect.objectContaining({ name: "user" })
				]),
				expect.any(String),
				expect.any(String), false, undefined);
		});

		it("should use custom roles when provided", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_789");

			const customRoles = [
				{ name: "manager", description: "Manager role" },
				{ name: "viewer", description: "Viewer role" }
			];

			await handleCreateApplication({
				applicationName: "App",
				roles: customRoles
			});

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"App",
				customRoles,
				expect.any(String),
				expect.any(String), false, undefined);
		});

		it("should use scoped scope by default", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({ applicationName: "App" });

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"App",
				expect.any(Array),
				"scoped",
				expect.any(String), false, undefined);
		});

		it("should use global scope when specified", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({
				applicationName: "Global App",
				scope: "global"
			});

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"Global App",
				expect.any(Array),
				"global",
				expect.any(String), false, undefined);
		});

		it("should use custom short description when provided", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({
				applicationName: "App",
				shortDescription: "My custom description"
			});

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"App",
				expect.any(Array),
				expect.any(String),
				"My custom description", false, undefined);
		});

		it("should generate default short description", async () => {
			(createApplication as Mock).mockResolvedValueOnce("tracker_123");

			await handleCreateApplication({ applicationName: "Test App" });

			expect(createApplication).toHaveBeenCalledWith(
				expect.any(String),
				"Test App",
				expect.any(Array),
				expect.any(String),
				expect.stringContaining("Test App"), false, undefined);
		});

		it("should handle API errors gracefully", async () => {
			(createApplication as Mock).mockRejectedValueOnce(
				new Error("Application creation failed")
			);

			await handleCreateApplication({ applicationName: "Failing App" });

			expect(createToolResponse).toHaveBeenCalledWith(null, "Application creation failed");
		});
	});
});
