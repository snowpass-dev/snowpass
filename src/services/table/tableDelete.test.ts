/**
 * Table DELETE service unit tests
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
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { deleteTableRecord, deleteTableRecords } from "./tableDelete.js";

/**
 * Helper to create mock response for DELETE (usually empty)
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
	contentLength?: string;
}) {
	const { statusCode = 204, body = {}, headers = {}, contentLength = "0" } = options;

	// Create a mock Headers object with get method
	const mockHeaders = {
		"content-type": "application/json",
		"content-length": contentLength,
		...headers,
		get: vi.fn((name: string) => {
			if (name === "content-length") return contentLength;
			return headers[name] || null;
		}),
		entries: vi.fn(() => Object.entries(headers).values())
	};

	return {
		statusCode,
		headers: mockHeaders,
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

describe("tableDelete", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("deleteTableRecord", () => {
		it("should delete a record from a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204,
					contentLength: "0"
				})
			);

			const sysId = "record_to_delete_123";
			const result = await deleteTableRecord("incident", sysId);

			expect(result).toEqual({});
		});

		it("should not report a redirect as a successful delete (#176)", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 302,
					headers: {
						"content-type": "text/html",
						location:
							"https://hibernate.example.com/api/snc/iron_dome_hibernate_api/instance_not_available"
					}
				})
			);

			await expect(deleteTableRecord("incident", "abc")).rejects.toThrow(
				/^non_json_response \(instance_unavailable\)/
			);
		});

		it("should call undici request with correct URL including sys_id", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204
				})
			);

			const sysId = "record_to_delete_123";
			await deleteTableRecord("incident", sysId);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain(`/api/now/table/incident/${sysId}`);
		});

		it("should use DELETE method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204
				})
			);

			await deleteTableRecord("incident", "sys_id_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("DELETE");
		});

		it("should include Accept header but not Content-Type", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204
				})
			);

			await deleteTableRecord("incident", "sys_id_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers.Accept).toBe("application/json");
			expect(requestOptions.headers["Content-Type"]).toBeUndefined();
		});

		it("should include authorization header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204
				})
			);

			await deleteTableRecord("incident", "sys_id_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should return headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204,
					headers: { "x-request-id": "12345" }
				})
			);

			const result = await deleteTableRecord("incident", "sys_id_123", true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});

		it("should handle response with content", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 200,
					body: { message: "Record deleted" },
					contentLength: "25"
				})
			);

			const result = await deleteTableRecord("incident", "sys_id_123");

			expect(result).toEqual({ message: "Record deleted" });
		});

		it("should throw error for API error response", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				headers: {
					get: vi.fn()
				},
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Record not found" } })
				}
			});

			await expect(deleteTableRecord("incident", "nonexistent_id")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});

		it("should throw error for 403 forbidden", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 403,
				headers: {
					get: vi.fn()
				},
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Access denied" } })
				}
			});

			await expect(deleteTableRecord("incident", "sys_id_123")).rejects.toThrow(
				"ServiceNow API error: 403"
			);
		});

		it("should surface the platform's refusal message and detail", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				headers: {
					get: vi.fn()
				},
				body: {
					json: vi.fn().mockResolvedValue({
						error: {
							message: "Data Policy Exception",
							detail: "Delete is not allowed on this table"
						}
					})
				}
			});

			await expect(deleteTableRecord("incident", "sys_id_123")).rejects.toThrow(
				"ServiceNow API error: 400 - Data Policy Exception - Delete is not allowed on this table"
			);
		});

		it("should handle empty response gracefully", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204,
					contentLength: "0"
				})
			);

			const result = await deleteTableRecord("incident", "sys_id_123");

			// Should return empty object for 204 No Content
			expect(result).toEqual({});
		});
	});

	describe("deleteTableRecords", () => {
		it("should delete multiple records", async () => {
			const sysIds = ["sys_id_1", "sys_id_2"];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						statusCode: 204
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						statusCode: 204
					})
				);

			const results = await deleteTableRecords("incident", sysIds);

			expect(results).toHaveLength(2);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error for empty sysIds array", async () => {
			await expect(deleteTableRecords("incident", [])).rejects.toThrow(
				"SysIds must be a non-empty array"
			);
		});

		it("should throw error for non-array sysIds", async () => {
			await expect(
				deleteTableRecords("incident", "not an array" as any)
			).rejects.toThrow("SysIds must be a non-empty array");
		});

		it("should return headers when requested for batch", async () => {
			const sysIds = ["sys_id_1"];

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 204,
					headers: { "x-request-id": "12345" }
				})
			);

			const result = await deleteTableRecords("incident", sysIds, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(Array.isArray(result.result)).toBe(true);
		});

		it("should process deletes in batches of 50", async () => {
			// Create 60 sysIds to test batching
			const sysIds = Array.from({ length: 60 }, (_, i) => `sys_id_${i + 1}`);

			// Mock 60 successful responses
			for (let i = 0; i < 60; i++) {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({
						statusCode: 204
					})
				);
			}

			const results = await deleteTableRecords("incident", sysIds);

			expect(results).toHaveLength(60);
			expect(request).toHaveBeenCalledTimes(60);
		});

		it("should stop on error during batch processing", async () => {
			const sysIds = ["sys_id_1", "sys_id_2"];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						statusCode: 204
					})
				)
				.mockResolvedValueOnce({
					statusCode: 404,
					headers: {
						get: vi.fn()
					},
					body: {
						json: vi.fn().mockResolvedValue({ error: { message: "Not found" } })
					}
				});

			await expect(deleteTableRecords("incident", sysIds)).rejects.toThrow();
		});

		it("should return empty results for successful batch delete", async () => {
			const sysIds = ["sys_id_1", "sys_id_2", "sys_id_3"];

			for (let i = 0; i < 3; i++) {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({
						statusCode: 204,
						contentLength: "0"
					})
				);
			}

			const results = await deleteTableRecords("incident", sysIds);

			expect(results).toHaveLength(3);
			results.forEach((result: any) => {
				expect(result).toEqual({});
			});
		});
	});
});
