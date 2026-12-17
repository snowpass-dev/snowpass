/**
 * Table GET service unit tests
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
import { getTableRecords, getTableRecord, getTableRecordCount } from "./tableGet.js";

// Sample mock data
const mockIncidentData = [
	{
		sys_id: "1234567890abcdef",
		number: "INC0010001",
		short_description: "Test incident 1",
		state: "1",
		priority: "3"
	},
	{
		sys_id: "abcdef1234567890",
		number: "INC0010002",
		short_description: "Test incident 2",
		state: "2",
		priority: "2"
	}
];

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = { result: [] }, headers = {} } = options;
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

describe("tableGet", () => {
	beforeEach(() => {
		// Reset AuthService singleton before each test
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getTableRecords", () => {
		it("should fetch records from a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const records = await getTableRecords("incident");

			expect(records).toBeDefined();
			expect(Array.isArray(records)).toBe(true);
			expect(records).toEqual(mockIncidentData);
		});

		it("should call undici request with correct URL", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await getTableRecords("incident");

			expect(request).toHaveBeenCalledWith(
				expect.stringContaining("/api/now/table/incident"),
				expect.any(Object)
			);
		});

		it("should apply query parameters", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			const params = {
				sysparm_limit: "5",
				sysparm_query: "state=1"
			};

			await getTableRecords("incident", params);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_limit=5");
			expect(calledUrl).toContain("sysparm_query=state%3D1");
		});

		it("should return headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData },
					headers: { "x-total-count": "2" }
				})
			);

			const result = await getTableRecords("incident", undefined, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(result.result).toEqual(mockIncidentData);
		});

		it("should throw error for API error response", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 404,
					body: { error: { message: "Table not found" } }
				})
			);

			await expect(getTableRecords("nonexistent_table")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});

		it("should surface the platform's refusal message and detail", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 400,
					body: {
						error: {
							message: "Data Policy Exception",
							detail: "Fields are mandatory: assignment_group"
						},
						status: "400"
					}
				})
			);

			await expect(getTableRecords("incident")).rejects.toThrow(
				"ServiceNow API error: 400 - Data Policy Exception - Fields are mandatory: assignment_group"
			);
		});

		it("should report a hibernated instance's HTML 302 as non_json_response (#176)", async () => {
			const response = createMockResponse({
				statusCode: 302,
				headers: {
					"content-type": "text/html",
					location:
						"https://hibernate.example.com/api/snc/iron_dome_hibernate_api/instance_not_available"
				}
			});
			response.body.json.mockRejectedValue(
				new SyntaxError(`Unexpected token '<', "<html>"... is not valid JSON`)
			);
			(request as Mock).mockResolvedValueOnce(response);

			const failure = getTableRecords("incident");
			await expect(failure).rejects.toThrow(/^non_json_response \(instance_unavailable\)/);
			await expect(failure).rejects.toThrow("https://test.service-now.com answered HTTP 302");
			expect(response.body.json).not.toHaveBeenCalled();
		});

		it("should report an HTML page served with 200 as non_json_response", async () => {
			const response = createMockResponse({
				statusCode: 200,
				headers: { "content-type": "text/html" }
			});
			(request as Mock).mockResolvedValueOnce(response);

			await expect(getTableRecord("incident", "abc")).rejects.toThrow(
				/^non_json_response \(unexpected_content_type\)/
			);
			expect(response.body.json).not.toHaveBeenCalled();
		});

		it("should include authorization header in request", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await getTableRecords("incident");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should include Accept header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData }
				})
			);

			await getTableRecords("incident");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers.Accept).toBe("application/json");
		});
	});

	describe("getTableRecord", () => {
		it("should fetch a single record by sys_id", async () => {
			const singleRecord = mockIncidentData[0];
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: singleRecord }
				})
			);

			const sysId = "1234567890abcdef";
			const record = await getTableRecord("incident", sysId);

			expect(record).toEqual(singleRecord);
		});

		it("should include sys_id in URL", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData[0] }
				})
			);

			const sysId = "1234567890abcdef";
			await getTableRecord("incident", sysId);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain(`/api/now/table/incident/${sysId}`);
		});

		it("should apply query parameters for single record", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData[0] }
				})
			);

			const sysId = "1234567890abcdef";
			const params = {
				sysparm_fields: "sys_id,number,short_description"
			};

			await getTableRecord("incident", sysId, params);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_fields=");
		});

		it("should return headers when requested for single record", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockIncidentData[0] },
					headers: { "x-total-count": "1" }
				})
			);

			const sysId = "1234567890abcdef";
			const result = await getTableRecord("incident", sysId, undefined, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});

		it("should throw error for non-existent record", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 404,
					body: { error: { message: "Record not found" } }
				})
			);

			const sysId = "nonexistent_sys_id";

			await expect(getTableRecord("incident", sysId)).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});

		it("should surface the platform's refusal message for a single record", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 403,
					body: { error: { message: "Access denied", detail: "ACL restricts this record" } }
				})
			);

			await expect(getTableRecord("incident", "sys_id_123")).rejects.toThrow(
				"ServiceNow API error: 403 - Access denied - ACL restricts this record"
			);
		});
	});

	describe("getTableRecordCount", () => {
		it("should return the count of records in a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [] },
					headers: { "x-total-count": "42" }
				})
			);

			const count = await getTableRecordCount("incident");

			expect(count).toBe(42);
		});

		it("should include count parameters in request", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [] },
					headers: { "x-total-count": "10" }
				})
			);

			await getTableRecordCount("incident");

			const calledUrl = (request as Mock).mock.calls[0][0];
			// X-Total-Count carries the count; sysparm_count is not a Table API parameter.
			expect(calledUrl).not.toContain("sysparm_count");
			expect(calledUrl).toContain("sysparm_limit=1");
		});

		it("should apply query filter when counting", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [] },
					headers: { "x-total-count": "5" }
				})
			);

			const params = {
				sysparm_query: "state=1"
			};

			const count = await getTableRecordCount("incident", params);

			expect(count).toBe(5);
			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_query=state%3D1");
		});

		it("should fail, not report zero, when the count header is missing", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [] }
					// No x-total-count header
				})
			);

			await expect(getTableRecordCount("empty_table")).rejects.toThrow("count_unavailable");
		});

		it("should report a real zero count", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: [] }, headers: { "x-total-count": "0" } })
			);

			expect(await getTableRecordCount("empty_table")).toBe(0);
		});
	});

	describe("Table API response handling", () => {
		it("asks the instance not to build the pagination Link header", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ body: { result: [] } }));
			await getTableRecords("incident", { sysparm_limit: "1" });
			expect((request as Mock).mock.calls[0][0]).toContain(
				"sysparm_suppress_pagination_header=true"
			);
		});

		it("refuses a URL over 8 KB before sending it", async () => {
			const ids = Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(32, "0"));
			await expect(
				getTableRecords("incident", { sysparm_query: `sys_idIN${ids.join(",")}` })
			).rejects.toThrow("query_too_long");
			expect(request).not.toHaveBeenCalled();
		});

		it("treats an HTTP 200 carrying an error body as a failure", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: {
						error: { message: "Transaction cancelled: maximum execution time exceeded" },
						status: "failure"
					}
				})
			);
			await expect(getTableRecords("syslog")).rejects.toThrow(/narrow it with an indexed filter/i);
		});
	});
});
