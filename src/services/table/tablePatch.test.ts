/**
 * Table PATCH service unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNC_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			companionPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { updateTableRecord, updateTableRecords } from "./tablePatch.js";

// Sample mock data
const mockUpdatedRecord = {
	sys_id: "existing_record_123",
	number: "INC0010001",
	short_description: "Updated incident",
	state: "2",
	sys_updated_on: "2024-01-02 00:00:00"
};

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = { result: mockUpdatedRecord }, headers = {} } = options;
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

describe("tablePatch", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("updateTableRecord", () => {
		it("should update a record in a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			const sysId = "existing_record_123";
			const data = { state: "2" };
			const result = await updateTableRecord("incident", sysId, data);

			expect(result).toEqual(mockUpdatedRecord);
		});

		it("should call undici request with correct URL including sys_id", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			const sysId = "existing_record_123";
			await updateTableRecord("incident", sysId, { state: "2" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain(`/api/now/table/incident/${sysId}`);
		});

		it("should use PATCH method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			await updateTableRecord("incident", "sys_id_123", { state: "2" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("PATCH");
		});

		it("should include Content-Type header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			await updateTableRecord("incident", "sys_id_123", { state: "2" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("application/json");
		});

		it("should include authorization header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			await updateTableRecord("incident", "sys_id_123", { state: "2" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should stringify data in body", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord }
				})
			);

			const data = { state: "2", priority: "1" };
			await updateTableRecord("incident", "sys_id_123", data);

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toBe(JSON.stringify(data));
		});

		it("should return headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await updateTableRecord("incident", "sys_id_123", { state: "2" }, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(result.result).toEqual(mockUpdatedRecord);
		});

		it("should throw error for API error response", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Record not found" } })
				}
			});

			await expect(
				updateTableRecord("incident", "nonexistent_id", { state: "2" })
			).rejects.toThrow("ServiceNow API error: 404");
		});

		it("should throw error for 403 forbidden", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 403,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Access denied" } })
				}
			});

			await expect(
				updateTableRecord("incident", "sys_id_123", { state: "2" })
			).rejects.toThrow("ServiceNow API error: 403");
		});
	});

	describe("updateTableRecords", () => {
		it("should update multiple records", async () => {
			const updates = [
				{ sysId: "sys_id_1", data: { state: "2" } },
				{ sysId: "sys_id_2", data: { state: "3" } }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockUpdatedRecord, sys_id: "sys_id_1" } }
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockUpdatedRecord, sys_id: "sys_id_2" } }
					})
				);

			const results = await updateTableRecords("incident", updates);

			expect(results).toHaveLength(2);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error for empty updates array", async () => {
			await expect(updateTableRecords("incident", [])).rejects.toThrow(
				"Updates must be a non-empty array"
			);
		});

		it("should throw error for non-array updates", async () => {
			await expect(
				updateTableRecords("incident", "not an array" as any)
			).rejects.toThrow("Updates must be a non-empty array");
		});

		it("should return headers when requested for batch", async () => {
			const updates = [{ sysId: "sys_id_1", data: { state: "2" } }];

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockUpdatedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await updateTableRecords("incident", updates, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(Array.isArray((result as { result: unknown[] }).result)).toBe(true);
		});

		it("should process updates in batches of 50", async () => {
			// Create 60 updates to test batching
			const updates = Array.from({ length: 60 }, (_, i) => ({
				sysId: `sys_id_${i + 1}`,
				data: { state: "2" }
			}));

			// Mock 60 successful responses
			for (let i = 0; i < 60; i++) {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockUpdatedRecord, sys_id: `sys_id_${i + 1}` } }
					})
				);
			}

			const results = await updateTableRecords("incident", updates);

			expect(results).toHaveLength(60);
			expect(request).toHaveBeenCalledTimes(60);
		});

		it("should stop on error during batch processing", async () => {
			const updates = [
				{ sysId: "sys_id_1", data: { state: "2" } },
				{ sysId: "sys_id_2", data: { state: "3" } }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: mockUpdatedRecord }
					})
				)
				.mockResolvedValueOnce({
					statusCode: 404,
					body: {
						json: vi.fn().mockResolvedValue({ error: { message: "Not found" } })
					}
				});

			await expect(updateTableRecords("incident", updates)).rejects.toThrow();
		});
	});
});
