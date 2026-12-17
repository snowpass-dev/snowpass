/**
 * updateTableRecord tool unit tests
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

// Wrap the update service so tests can assert a dry run never writes, while
// keeping the real implementation for the write-path tests.
vi.mock("../../services/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../services/index.js")>();
	return { ...actual, updateTableRecord: vi.fn(actual.updateTableRecord) };
});

// Schema lookups (value checks, write verification) are covered in their own
// tests; here they report "unknown" so the canned responses reach the write.
vi.mock("@utils/tableSchema.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("@utils/tableSchema.js")>()),
	getTableColumns: vi.fn(async () => null)
}));

// Import after mocks are set up
import { request } from "undici";
import { updateTableRecordTool, handleUpdateTableRecord } from "./updateTableRecord.js";
import { createToolResponse } from "../../utils/toolHelpers.js";
import { updateTableRecord } from "../../services/index.js";

// Sample mock data
const mockUpdatedRecord = {
	sys_id: "record_123",
	number: "INC0010001",
	short_description: "Updated incident",
	state: "2"
};

const mockDictionaryFields = [
	{ element: "short_description", column_label: "Short description", mandatory: "true" },
	{ element: "state", column_label: "State", mandatory: "false" }
];

function createMockResponse(body: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("updateTableRecord tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("updateTableRecordTool definition", () => {
		it("should have the correct name", () => {
			expect(updateTableRecordTool.name).toBe("update_table_record");
		});

		it("should have a description", () => {
			expect(updateTableRecordTool.description).toBeDefined();
		});

		it("should require table, sys_id, and data parameters", () => {
			expect(updateTableRecordTool.inputSchema.required).toContain("table");
			expect(updateTableRecordTool.inputSchema.required).toContain("sys_id");
			expect(updateTableRecordTool.inputSchema.required).toContain("data");
		});

		it("should have validateMandatoryFields with default false", () => {
			const props = updateTableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.validateMandatoryFields).toBeDefined();
			expect(props.validateMandatoryFields.default).toBe(false);
		});

		it("should have a dry_run flag", () => {
			const props = updateTableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.dry_run).toBeDefined();
			expect(props.dry_run.type).toBe("boolean");
		});
	});

	describe("handleUpdateTableRecord", () => {
		it("should update a record successfully", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockUpdatedRecord })
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should use PATCH method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockUpdatedRecord })
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" }
			});

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("PATCH");
		});

		it("should include sys_id in URL", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockUpdatedRecord })
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" }
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/incident/record_123");
		});

		it("should skip validation by default", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockUpdatedRecord })
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" }
			});

			// Should only have one request (the update), not the dictionary query
			expect(request).toHaveBeenCalledTimes(1);
		});

		it("should validate mandatory fields when enabled", async () => {
			// Mock dictionary call first
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ result: mockDictionaryFields }, 200))
				.mockResolvedValueOnce(createMockResponse({ result: mockUpdatedRecord }));

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { short_description: "Test" },
				validateMandatoryFields: true
			});

			// Should have two requests (dictionary + update)
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should return error on missing mandatory fields when validation enabled", async () => {
			const fieldsWithMandatory = [
				{ element: "caller_id", column_label: "Caller", mandatory: "true" }
			];
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: fieldsWithMandatory }, 200)
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: {}, // Missing caller_id
				validateMandatoryFields: true
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Missing mandatory fields")
			);
		});

		it("should handle API errors gracefully", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Record not found" } })
				}
			});

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "nonexistent_id",
				data: { state: "2" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, expect.any(String));
		});

		it("should include updated record in response", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockUpdatedRecord })
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" }
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					success: true,
					record: mockUpdatedRecord
				})
			);
		});

		it("should work with different tables", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: { sys_id: "user_123", active: "true" } })
			);

			await handleUpdateTableRecord({
				table: "sys_user",
				sys_id: "user_123",
				data: { active: "true" }
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_user/user_123");
		});

		it("should fail when dictionary response is not an array", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: { not: "an array" } }, 200)
			);

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" },
				validateMandatoryFields: true
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Failed to get mandatory fields for table incident")
			);
			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Failed to get table fields")
			);
		});

		it("should wrap dictionary fetch failures with table context", async () => {
			(request as Mock).mockRejectedValue(new Error("network down"));

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: { state: "2" },
				validateMandatoryFields: true
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining(
					"Failed to get mandatory fields for table incident: network down"
				)
			);
		});

		it("should skip sys_ prefixed fields during mandatory validation", async () => {
			const sysOnlyMandatory = [
				{ element: "sys_updated_on", column_label: "Sys updated on", mandatory: "true" }
			];
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ result: sysOnlyMandatory }, 200))
				.mockResolvedValueOnce(createMockResponse({ result: mockUpdatedRecord }));

			await handleUpdateTableRecord({
				table: "incident",
				sys_id: "record_123",
				data: {},
				validateMandatoryFields: true
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, record: mockUpdatedRecord })
			);
		});

		describe("dry_run", () => {
			const currentRecord = {
				sys_id: "record_123",
				short_description: "Old description",
				state: "1"
			};

			it("should not call the update service", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: currentRecord })
				);

				await handleUpdateTableRecord({
					table: "incident",
					sys_id: "record_123",
					data: { state: "2" },
					dry_run: true
				});

				expect(updateTableRecord).not.toHaveBeenCalled();
				const patchCall = (request as Mock).mock.calls.find(
					(call) => call[1]?.method === "PATCH"
				);
				expect(patchCall).toBeUndefined();
			});

			it("should report only changed fields as a diff", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: currentRecord })
				);

				const response = await handleUpdateTableRecord({
					table: "incident",
					sys_id: "record_123",
					data: { short_description: "New description", state: "1" },
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body.diff).toEqual({
					short_description: { before: "Old description", after: "New description" }
				});
			});

			it("should label the preview and explain how to apply it", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: currentRecord })
				);

				const response = await handleUpdateTableRecord({
					table: "incident",
					sys_id: "record_123",
					data: { state: "2" },
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body).toEqual({
					action: "dry_run",
					would: "update",
					table: "incident",
					sys_id: "record_123",
					diff: { state: { before: "1", after: "2" } },
					note: "No record was updated. Re-run without dry_run to apply."
				});
			});

			it("should fetch only the fields being changed", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: currentRecord })
				);

				await handleUpdateTableRecord({
					table: "incident",
					sys_id: "record_123",
					data: { state: "2", short_description: "New" },
					dry_run: true
				});

				const calledUrl = (request as Mock).mock.calls[0][0];
				expect(calledUrl).toContain("sysparm_fields=state%2Cshort_description");
			});
		});
	});
});
