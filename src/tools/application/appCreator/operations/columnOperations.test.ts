/**
 * Tests for App Creator column operations
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock the app creator service
vi.mock("../../../../services/appcreator/index.js", () => ({
	performAppCreatorAction: vi.fn()
}));

// Mock logger
vi.mock("../../../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Import after mocks are set up
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import { handleColumnAddition } from "./columnOperations.js";

describe("handleColumnAddition", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should throw when table name is missing", async () => {
		await expect(
			handleColumnAddition({
				action: "add_columns",
				appScopeSysId: "scope_1",
				addColumns: { columns: [{ name: "f", type: "string" }] },
				waitForCompletion: false,
				pollEveryMs: 2000,
				timeoutMs: 120000
			} as any)
		).rejects.toThrow("Table name is required for column addition operation");

		expect(performAppCreatorAction).not.toHaveBeenCalled();
	});

	it("should delegate to performAppCreatorAction with add_columns parameters", async () => {
		const serviceResult = { result: { state: "complete" } };
		(performAppCreatorAction as Mock).mockResolvedValueOnce(serviceResult);

		const addColumns = {
			columns: [
				{
					name: "priority",
					label: "Priority",
					type: "choice",
					choices: [
						{ label: "High", value: "high" },
						{ label: "Low", value: "low" }
					]
				},
				{ name: "due_date", label: "Due Date", type: "glide_date" }
			]
		};

		const result = await handleColumnAddition({
			action: "add_columns",
			appScopeSysId: "scope_1",
			table: "x_snc_demo_to_do",
			addColumns,
			waitForCompletion: true,
			pollEveryMs: 500,
			timeoutMs: 30000,
			instanceUrl: "https://dev12345.service-now.com"
		} as any);

		expect(performAppCreatorAction).toHaveBeenCalledWith({
			action: "add_columns",
			appScopeSysId: "scope_1",
			table: "x_snc_demo_to_do",
			addColumns,
			waitForCompletion: true,
			pollEveryMs: 500,
			timeoutMs: 30000,
			instanceUrl: "https://dev12345.service-now.com"
		});
		expect(result).toBe(serviceResult);
	});

	it("should propagate service failures", async () => {
		(performAppCreatorAction as Mock).mockRejectedValueOnce(
			new Error("ServiceNow API error: 400")
		);

		await expect(
			handleColumnAddition({
				action: "add_columns",
				appScopeSysId: "scope_1",
				table: "t1",
				addColumns: { columns: [{ name: "f", type: "string" }] },
				waitForCompletion: false,
				pollEveryMs: 2000,
				timeoutMs: 120000
			} as any)
		).rejects.toThrow("ServiceNow API error: 400");
	});
});
