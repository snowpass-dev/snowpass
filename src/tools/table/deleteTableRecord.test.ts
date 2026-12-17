/**
 * deleteTableRecord tool unit tests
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

// Wrap the delete services so tests can assert a dry run never writes, while
// keeping the real implementations for the write-path tests.
vi.mock("../../services/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../services/index.js")>();
	return {
		...actual,
		deleteTableRecord: vi.fn(actual.deleteTableRecord),
		deleteTableRecords: vi.fn(actual.deleteTableRecords)
	};
});

// Import after mocks are set up
import { request } from "undici";
import {
	deleteTableRecordTool,
	deleteTableRecordsTool,
	handleDeleteTableRecord,
	handleDeleteTableRecords
} from "./deleteTableRecord.js";
import { createToolResponse } from "../../utils/toolHelpers.js";
import { deleteTableRecord, deleteTableRecords } from "../../services/index.js";

function createMockResponse(statusCode = 204, body: unknown = {}) {
	return {
		statusCode,
		headers: { get: () => "0" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("deleteTableRecord tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("deleteTableRecordTool definition", () => {
		it("should have the correct name", () => {
			expect(deleteTableRecordTool.name).toBe("delete_table_record");
		});

		it("should require table and sys_id parameters", () => {
			expect(deleteTableRecordTool.inputSchema.required).toContain("table");
			expect(deleteTableRecordTool.inputSchema.required).toContain("sys_id");
		});

		it("should have a dry_run flag", () => {
			const props = deleteTableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.dry_run).toBeDefined();
			expect(props.dry_run.type).toBe("boolean");
		});
	});

	describe("deleteTableRecordsTool definition", () => {
		it("should have the correct name", () => {
			expect(deleteTableRecordsTool.name).toBe("delete_table_records");
		});

		it("should require table and sys_ids parameters", () => {
			expect(deleteTableRecordsTool.inputSchema.required).toContain("table");
			expect(deleteTableRecordsTool.inputSchema.required).toContain("sys_ids");
		});

		it("should have a dry_run flag", () => {
			const props = deleteTableRecordsTool.inputSchema.properties as Record<string, any>;
			expect(props.dry_run).toBeDefined();
			expect(props.dry_run.type).toBe("boolean");
		});
	});

	describe("handleDeleteTableRecord", () => {
		it("should delete a record successfully", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse());

			await handleDeleteTableRecord({ table: "incident", sys_id: "record_123" });

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should use DELETE method", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse());

			await handleDeleteTableRecord({ table: "incident", sys_id: "record_123" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("DELETE");
		});

		it("should include table and sys_id in URL", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse());

			await handleDeleteTableRecord({ table: "incident", sys_id: "record_123" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/incident/record_123");
		});

		it("should work with different tables", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse());

			await handleDeleteTableRecord({ table: "sys_user", sys_id: "user_123" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_user/user_123");
		});

		it("should handle API errors gracefully", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				headers: { get: () => "0" },
				body: { json: vi.fn().mockResolvedValue({ error: { message: "Record not found" } }) }
			});

			await handleDeleteTableRecord({ table: "incident", sys_id: "nonexistent_id" });

			expect(createToolResponse).toHaveBeenCalledWith(null, expect.any(String));
		});

		describe("dry_run", () => {
			const record = {
				sys_id: "record_123",
				number: "INC0010001",
				short_description: "Printer on fire"
			};

			it("should not call the delete service", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse(200, { result: record }));

				await handleDeleteTableRecord({
					table: "incident",
					sys_id: "record_123",
					dry_run: true
				});

				expect(deleteTableRecord).not.toHaveBeenCalled();
				const deleteCall = (request as Mock).mock.calls.find(
					(call) => call[1]?.method === "DELETE"
				);
				expect(deleteCall).toBeUndefined();
			});

			it("should return the record that would be deleted", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse(200, { result: record }));

				const response = await handleDeleteTableRecord({
					table: "incident",
					sys_id: "record_123",
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body).toEqual({
					action: "dry_run",
					would: "delete",
					table: "incident",
					sys_id: "record_123",
					record,
					note: "No record was deleted. Re-run without dry_run to apply."
				});
			});

			it("should cap long string fields so the preview stays small", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse(200, {
						result: { ...record, description: "z".repeat(2000) }
					})
				);

				const response = await handleDeleteTableRecord({
					table: "incident",
					sys_id: "record_123",
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body.record.description).toMatch(/…$/);
				expect(JSON.stringify(body.record).length).toBeLessThanOrEqual(500);
			});
		});
	});

	describe("handleDeleteTableRecords", () => {
		it("should delete multiple records successfully", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse())
				.mockResolvedValueOnce(createMockResponse());

			await handleDeleteTableRecords({ table: "incident", sys_ids: ["id_1", "id_2"] });

			expect(request).toHaveBeenCalledTimes(2);
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should handle API errors gracefully", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 500,
				headers: { get: () => "0" },
				body: { json: vi.fn().mockResolvedValue({ error: { message: "Server error" } }) }
			});

			await handleDeleteTableRecords({ table: "incident", sys_ids: ["id_1"] });

			expect(createToolResponse).toHaveBeenCalledWith(null, expect.any(String));
		});

		describe("dry_run", () => {
			it("should not call the delete service or read any record", async () => {
				await handleDeleteTableRecords({
					table: "incident",
					sys_ids: ["id_1", "id_2"],
					dry_run: true
				});

				expect(deleteTableRecords).not.toHaveBeenCalled();
				expect(request).not.toHaveBeenCalled();
			});

			it("should report the count, the full id list and a capped sample", async () => {
				const sys_ids = Array.from({ length: 15 }, (_, i) => `id_${i + 1}`);

				const response = await handleDeleteTableRecords({
					table: "incident",
					sys_ids,
					dry_run: true
				});

				const body = JSON.parse(response.content[0].text);
				expect(body).toEqual({
					action: "dry_run",
					would: "delete",
					table: "incident",
					count: 15,
					sys_ids,
					sample: sys_ids.slice(0, 10),
					note: "No record was deleted. Re-run without dry_run to apply."
				});
				expect(body.sample).toHaveLength(10);
			});
		});
	});
});
