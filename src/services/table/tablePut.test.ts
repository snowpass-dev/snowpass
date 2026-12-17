/**
 * Table PUT service unit tests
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
import { replaceTableRecord, replaceTableRecords } from "./tablePut.js";

// Sample mock data
const mockReplacedRecord = {
	sys_id: "existing_record_123",
	number: "INC0010001",
	short_description: "Replaced incident",
	state: "1",
	priority: "3",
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
	const { statusCode = 200, body = { result: mockReplacedRecord }, headers = {} } = options;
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

describe("tablePut", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("replaceTableRecord", () => {
		it("should replace a record in a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			const sysId = "existing_record_123";
			const data = {
				short_description: "Replaced incident",
				state: "1",
				priority: "3"
			};
			const result = await replaceTableRecord("incident", sysId, data);

			expect(result).toEqual(mockReplacedRecord);
		});

		it("should call undici request with correct URL including sys_id", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			const sysId = "existing_record_123";
			await replaceTableRecord("incident", sysId, { short_description: "Test" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain(`/api/now/table/incident/${sysId}`);
		});

		it("should use PUT method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			await replaceTableRecord("incident", "sys_id_123", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("PUT");
		});

		it("should include Content-Type header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			await replaceTableRecord("incident", "sys_id_123", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("application/json");
		});

		it("should include authorization header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			await replaceTableRecord("incident", "sys_id_123", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should stringify data in body", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord }
				})
			);

			const data = { short_description: "Test", state: "1", priority: "3" };
			await replaceTableRecord("incident", "sys_id_123", data);

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toBe(JSON.stringify(data));
		});

		it("should return headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await replaceTableRecord(
				"incident",
				"sys_id_123",
				{ short_description: "Test" },
				true
			);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(result.result).toEqual(mockReplacedRecord);
		});

		it("should throw error for API error response", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Record not found" } })
				}
			});

			await expect(
				replaceTableRecord("incident", "nonexistent_id", { short_description: "Test" })
			).rejects.toThrow("ServiceNow API error: 404");
		});

		it("should throw error for validation error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Mandatory field missing" } })
				}
			});

			await expect(
				replaceTableRecord("incident", "sys_id_123", {})
			).rejects.toThrow("ServiceNow API error: 400");
		});
	});

	describe("replaceTableRecords", () => {
		it("should replace multiple records", async () => {
			const replacements = [
				{ sysId: "sys_id_1", data: { short_description: "Record 1" } },
				{ sysId: "sys_id_2", data: { short_description: "Record 2" } }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockReplacedRecord, sys_id: "sys_id_1" } }
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockReplacedRecord, sys_id: "sys_id_2" } }
					})
				);

			const results = await replaceTableRecords("incident", replacements);

			expect(results).toHaveLength(2);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error for empty replacements array", async () => {
			await expect(replaceTableRecords("incident", [])).rejects.toThrow(
				"Replacements must be a non-empty array"
			);
		});

		it("should throw error for non-array replacements", async () => {
			await expect(
				replaceTableRecords("incident", "not an array" as any)
			).rejects.toThrow("Replacements must be a non-empty array");
		});

		it("should return headers when requested for batch", async () => {
			const replacements = [{ sysId: "sys_id_1", data: { short_description: "Test" } }];

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockReplacedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await replaceTableRecords("incident", replacements, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(Array.isArray((result as { result: unknown[] }).result)).toBe(true);
		});

		it("should process replacements in batches of 50", async () => {
			// Create 60 replacements to test batching
			const replacements = Array.from({ length: 60 }, (_, i) => ({
				sysId: `sys_id_${i + 1}`,
				data: { short_description: `Record ${i + 1}` }
			}));

			// Mock 60 successful responses
			for (let i = 0; i < 60; i++) {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockReplacedRecord, sys_id: `sys_id_${i + 1}` } }
					})
				);
			}

			const results = await replaceTableRecords("incident", replacements);

			expect(results).toHaveLength(60);
			expect(request).toHaveBeenCalledTimes(60);
		});

		it("should stop on error during batch processing", async () => {
			const replacements = [
				{ sysId: "sys_id_1", data: { short_description: "Record 1" } },
				{ sysId: "sys_id_2", data: { short_description: "Record 2" } }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: mockReplacedRecord }
					})
				)
				.mockResolvedValueOnce({
					statusCode: 404,
					body: {
						json: vi.fn().mockResolvedValue({ error: { message: "Not found" } })
					}
				});

			await expect(replaceTableRecords("incident", replacements)).rejects.toThrow();
		});
	});
});
