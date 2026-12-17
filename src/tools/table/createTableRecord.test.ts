/**
 * createTableRecord tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

// Mock toolHelpers
vi.mock("../../utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: JSON.stringify({ error }) }] };
		}
		return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
	})
}));
vi.mock("../../utils/scopeResolver.js", () => ({
	resolveScopeToSysId: vi.fn().mockResolvedValue("scope_sys_id_123")
}));

// Wrap the create service so tests can assert a dry run never writes, while
// keeping the real implementation for the write-path tests. The mandatory-field
// service is spied out so the preflight is observable without the network.
vi.mock("../../services/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../services/index.js")>();
	return {
		...actual,
		createTableRecord: vi.fn(actual.createTableRecord),
		getMandatoryFields: vi.fn()
	};
});

// Mock tableResolver
vi.mock("../../utils/tableResolver.js", () => ({
	resolveTableToName: vi.fn().mockResolvedValue("incident"),
	TableResolutionError: class TableResolutionError extends Error {
		tableInfo: string;
		constructor(message: string, tableInfo: string) {
			super(message);
			this.tableInfo = tableInfo;
		}
	}
}));

// Schema lookups (value checks, write verification) are covered in their own
// tests; here they report "unknown" so the canned responses reach the write.
vi.mock("@utils/tableSchema.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("@utils/tableSchema.js")>()),
	getTableColumns: vi.fn(async () => null)
}));

// Import after mocks are set up
import { request } from "undici";
import { createTableRecordTool, handleCreateTableRecord } from "./createTableRecord.js";
import { createToolResponse } from "../../utils/toolHelpers.js";
import { resolveScopeToSysId } from "../../utils/scopeResolver.js";
import { resolveTableToName } from "../../utils/tableResolver.js";
import { createTableRecord, getMandatoryFields } from "../../services/index.js";

// Sample mock data
const mockCreatedRecord = {
	sys_id: "new_record_123",
	number: "INC0010001",
	short_description: "Test incident"
};

const emptyMandatoryFields = { table: "incident", dictionary: [], data_policy: [] };

function createMockResponse(body: unknown, statusCode = 201) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("createTableRecord tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
		(resolveTableToName as Mock).mockResolvedValue("incident");
		(resolveScopeToSysId as Mock).mockResolvedValue("scope_sys_id_123");
		(getMandatoryFields as Mock).mockResolvedValue(emptyMandatoryFields);
	});

	describe("createTableRecordTool definition", () => {
		it("should have the correct name", () => {
			expect(createTableRecordTool.name).toBe("create_table_record");
		});

		it("should have a description", () => {
			expect(createTableRecordTool.description).toBeDefined();
		});

		it("should require table and data parameters", () => {
			expect(createTableRecordTool.inputSchema.required).toContain("table");
			expect(createTableRecordTool.inputSchema.required).toContain("data");
		});

		it("should have validateMandatoryFields with default true", () => {
			const props = createTableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.validateMandatoryFields).toBeDefined();
			expect(props.validateMandatoryFields.default).toBe(true);
		});

		it("should have a dry_run flag", () => {
			const props = createTableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.dry_run).toBeDefined();
			expect(props.dry_run.type).toBe("boolean");
		});
	});

	describe("handleCreateTableRecord", () => {
		it("should create a record successfully", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should resolve table name before creating", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" }
			});

			expect(resolveTableToName).toHaveBeenCalledWith("incident", undefined);
		});

		it("should read mandatory fields for the resolved table", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" }
			});

			expect(getMandatoryFields).toHaveBeenCalledWith("incident", undefined);
		});

		it("should skip validation when validateMandatoryFields is false", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" },
				validateMandatoryFields: false
			});

			expect(getMandatoryFields).not.toHaveBeenCalled();
			expect(request).toHaveBeenCalledTimes(1);
		});

		it("should resolve scope when provided", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" },
				scope: "x_custom_app"
			});

			expect(resolveScopeToSysId).toHaveBeenCalledWith("x_custom_app", undefined);
		});

		it("should return error response on missing mandatory fields", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce({
				table: "incident",
				dictionary: [
					{
						field: "caller_id",
						source: "dictionary",
						label: "Caller",
						type: "reference"
					}
				],
				data_policy: []
			});

			await handleCreateTableRecord({
				table: "incident",
				data: {} // Missing caller_id
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Missing mandatory fields")
			);
		});

		it("should name the policy when a data-policy field is missing", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce({
				table: "incident",
				dictionary: [],
				data_policy: [
					{
						field: "assignment_group",
						source: "data_policy",
						policy: "Incident closure fields",
						applies_when: "state=7"
					}
				]
			});

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining(
					"assignment_group (assignment_group) [policy: Incident closure fields]"
				)
			);
		});

		it("should skip sys_ fields in mandatory validation", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce({
				table: "incident",
				dictionary: [{ field: "sys_id", source: "dictionary", label: "Sys ID" }],
				data_policy: []
			});
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" } // No sys_id needed
			});

			// Should succeed because sys_ fields are skipped
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should handle table resolution error", async () => {
			const { TableResolutionError } = await import("../../utils/tableResolver.js");
			(resolveTableToName as Mock).mockRejectedValueOnce(
				new TableResolutionError("Table not found", "nonexistent_table")
			);

			await handleCreateTableRecord({
				table: "nonexistent_table",
				data: { short_description: "Test" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Could not resolve table")
			);
		});

		it("should use POST method", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockCreatedRecord }));

			await handleCreateTableRecord({
				table: "incident",
				data: { short_description: "Test" }
			});

			const postCall = (request as Mock).mock.calls.find(
				(call) => call[1]?.method === "POST"
			);
			expect(postCall).toBeDefined();
		});

		describe("dry_run", () => {
			it("should not call the create service", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: [] }, 200));

				await handleCreateTableRecord({
					table: "incident",
					data: { short_description: "Test" },
					dry_run: true
				});

				expect(createTableRecord).not.toHaveBeenCalled();
				const postCall = (request as Mock).mock.calls.find(
					(call) => call[1]?.method === "POST"
				);
				expect(postCall).toBeUndefined();
			});

			it("should report what it would create", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: [] }, 200));

				const response = await handleCreateTableRecord({
					table: "incident",
					data: { short_description: "Test" },
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body).toEqual({
					action: "dry_run",
					would: "create",
					table: "incident",
					payload: { short_description: "Test" },
					note: "No record was created. Re-run without dry_run to apply."
				});
			});

			it("should include the resolved scope in the payload", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: [] }, 200));

				const response = await handleCreateTableRecord({
					table: "incident",
					data: { short_description: "Test" },
					scope: "x_custom_app",
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body.payload).toEqual({
					short_description: "Test",
					sys_scope: "scope_sys_id_123"
				});
			});

			it("should still fail on a missing mandatory field", async () => {
				(getMandatoryFields as Mock).mockResolvedValue({
					table: "incident",
					dictionary: [{ field: "caller_id", source: "dictionary", label: "Caller" }],
					data_policy: []
				});

				const response = await handleCreateTableRecord({
					table: "incident",
					data: {},
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body.error).toContain("Missing mandatory fields");
				expect(createTableRecord).not.toHaveBeenCalled();
			});
		});
	});
});
