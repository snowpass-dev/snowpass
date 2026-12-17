/**
 * Table POST service unit tests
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
import { createTableRecord, createTableRecords } from "./tablePost.js";

// Sample mock data
const mockCreatedRecord = {
	sys_id: "new_record_123",
	number: "INC0010003",
	short_description: "New test incident",
	state: "1",
	sys_created_on: "2024-01-01 00:00:00"
};

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 201, body = { result: mockCreatedRecord }, headers = {} } = options;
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

describe("tablePost", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("createTableRecord", () => {
		it("should create a record in a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			const data = { short_description: "New test incident" };
			const result = await createTableRecord("incident", data);

			expect(result).toEqual(mockCreatedRecord);
		});

		it("should call undici request with correct URL", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			await createTableRecord("incident", { short_description: "Test" });

			expect(request).toHaveBeenCalledWith(
				expect.stringContaining("/api/now/table/incident"),
				expect.any(Object)
			);
		});

		it("should use POST method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			await createTableRecord("incident", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("POST");
		});

		it("should include Content-Type header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			await createTableRecord("incident", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("application/json");
		});

		it("should include authorization header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			await createTableRecord("incident", { short_description: "Test" });

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should stringify data in body", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			const data = { short_description: "Test", priority: "3" };
			await createTableRecord("incident", data);

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toBe(JSON.stringify(data));
		});

		it("should apply query parameters", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord }
				})
			);

			const params = { sysparm_display_value: "true" };
			await createTableRecord("incident", { short_description: "Test" }, params);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_display_value=true");
		});

		it("should return headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await createTableRecord(
				"incident",
				{ short_description: "Test" },
				undefined,
				true
			);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(result.result).toEqual(mockCreatedRecord);
		});

		it("should throw error for API error response", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: {
					json: vi
						.fn()
						.mockResolvedValue({ error: { message: "Invalid field value" } })
				}
			});

			await expect(
				createTableRecord("incident", { invalid_field: "value" })
			).rejects.toThrow("ServiceNow API error: 400");
		});

		it("should throw error for 500 server error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 500,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Internal error" } })
				}
			});

			await expect(createTableRecord("incident", { short_description: "Test" })).rejects.toThrow(
				"ServiceNow API error: 500"
			);
		});
	});

	describe("createTableRecords", () => {
		it("should create multiple records", async () => {
			const records = [
				{ short_description: "Incident 1" },
				{ short_description: "Incident 2" }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockCreatedRecord, short_description: "Incident 1" } }
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { ...mockCreatedRecord, short_description: "Incident 2" } }
					})
				);

			const results = await createTableRecords("incident", records);

			expect(results).toHaveLength(2);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error for empty records array", async () => {
			await expect(createTableRecords("incident", [])).rejects.toThrow(
				"Records must be a non-empty array"
			);
		});

		it("should throw error for non-array records", async () => {
			await expect(
				createTableRecords("incident", "not an array" as any)
			).rejects.toThrow("Records must be a non-empty array");
		});

		it("should return headers when requested for batch", async () => {
			const records = [{ short_description: "Incident 1" }];

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockCreatedRecord },
					headers: { "x-total-count": "1" }
				})
			);

			const result = await createTableRecords("incident", records, undefined, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(Array.isArray((result as { result: unknown[] }).result)).toBe(true);
		});

		it("should process records in batches of 50", async () => {
			// Create 60 records to test batching
			const records = Array.from({ length: 60 }, (_, i) => ({
				short_description: `Incident ${i + 1}`
			}));

			// Mock 60 successful responses
			for (let i = 0; i < 60; i++) {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({
						body: {
							result: { ...mockCreatedRecord, short_description: `Incident ${i + 1}` }
						}
					})
				);
			}

			const results = await createTableRecords("incident", records);

			expect(results).toHaveLength(60);
			expect(request).toHaveBeenCalledTimes(60);
		});

		it("should stop on error during batch processing", async () => {
			const records = [
				{ short_description: "Incident 1" },
				{ short_description: "Incident 2" }
			];

			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: mockCreatedRecord }
					})
				)
				.mockResolvedValueOnce({
					statusCode: 400,
					body: {
						json: vi.fn().mockResolvedValue({ error: { message: "Error" } })
					}
				});

			await expect(createTableRecords("incident", records)).rejects.toThrow();
		});
	});
});
