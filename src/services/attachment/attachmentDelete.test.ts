/**
 * attachmentDelete service unit tests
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

// Mock logger and error utilities
vi.mock("../../utils/index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	},
	getErrorMessage: vi.fn((err) => (err instanceof Error ? err.message : String(err)))
}));

// Import after mocks are set up
import { request } from "undici";
import {
	deleteAttachment,
	deleteAttachments,
	deleteRecordAttachments
} from "./attachmentDelete.js";

function createMockDeleteResponse(statusCode = 204, contentLength = "0", body: unknown = {}) {
	return {
		statusCode,
		headers: {
			get: vi.fn((key: string) => {
				if (key === "content-length") return contentLength;
				return null;
			}),
			entries: vi.fn().mockReturnValue([])
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

describe("attachmentDelete service", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("deleteAttachment", () => {
		it("should return empty object on successful delete", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			const result = await deleteAttachment("attach_123");

			expect(result).toEqual({});
		});

		it("should call DELETE on the correct endpoint", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			await deleteAttachment("attach_456");

			const calledUrl = (request as Mock).mock.calls[0][0];
			const calledOptions = (request as Mock).mock.calls[0][1];
			expect(calledUrl).toContain("/api/now/attachment/attach_456");
			expect(calledOptions.method).toBe("DELETE");
		});

		it("should include auth headers in request", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			await deleteAttachment("attach_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
		});

		it("should return result and headers when returnHeaders is true", async () => {
			const mockResponseData = { sys_id: "attach_123" };
			const mockResponse = {
				statusCode: 200,
				headers: {
					get: vi.fn((key: string) => {
						if (key === "content-length") return "25";
						return null;
					}),
					entries: vi.fn().mockReturnValue([["x-request-id", "abc"]])
				},
				body: {
					json: vi.fn().mockResolvedValue(mockResponseData)
				}
			};
			(request as Mock).mockResolvedValueOnce(mockResponse);

			const result: any = await deleteAttachment("attach_123", true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(result.result).toEqual(mockResponseData);
		});

		it("should throw on 4xx response", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(404, "0"));

			await expect(deleteAttachment("nonexistent_id")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});

		it("should throw on 5xx response", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(500, "0"));

			await expect(deleteAttachment("attach_123")).rejects.toThrow(
				"ServiceNow API error: 500"
			);
		});

		it("should propagate network errors", async () => {
			const networkError = new Error("Network connection failed");
			(request as Mock).mockRejectedValueOnce(networkError);

			await expect(deleteAttachment("attach_123")).rejects.toThrow(
				"Network connection failed"
			);
		});

		it("should parse JSON body when content-length is not '0'", async () => {
			const bodyData = { deleted: true };
			const mockResponse = {
				statusCode: 200,
				headers: {
					get: vi.fn((key: string) => {
						if (key === "content-length") return "20";
						return null;
					}),
					entries: vi.fn().mockReturnValue([])
				},
				body: {
					json: vi.fn().mockResolvedValue(bodyData)
				}
			};
			(request as Mock).mockResolvedValueOnce(mockResponse);

			const result = await deleteAttachment("attach_123");

			expect(result).toEqual(bodyData);
			expect(mockResponse.body.json).toHaveBeenCalled();
		});

		it("should skip JSON parse when content-length is '0'", async () => {
			const mockResponse = createMockDeleteResponse(204, "0");
			(request as Mock).mockResolvedValueOnce(mockResponse);

			const result = await deleteAttachment("attach_123");

			expect(result).toEqual({});
			expect(mockResponse.body.json).not.toHaveBeenCalled();
		});
	});

	describe("deleteAttachments", () => {
		it("should throw when sysIds is an empty array", async () => {
			await expect(deleteAttachments([])).rejects.toThrow(
				"SysIds must be a non-empty array"
			);
		});

		it("should throw when sysIds is not an array", async () => {
			await expect(deleteAttachments("attach_123" as any)).rejects.toThrow(
				"SysIds must be a non-empty array"
			);
		});

		it("should call deleteAttachment for each sysId and return results array", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"))
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			const result = await deleteAttachments(["attach_1", "attach_2"]);

			expect(request).toHaveBeenCalledTimes(2);
			expect(result).toEqual([{}, {}]);
		});

		it("should call correct endpoints for each sysId", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"))
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			await deleteAttachments(["attach_aaa", "attach_bbb"]);

			const firstUrl = (request as Mock).mock.calls[0][0];
			const secondUrl = (request as Mock).mock.calls[1][0];
			expect(firstUrl).toContain("attach_aaa");
			expect(secondUrl).toContain("attach_bbb");
		});

		it("should return merged result with headers when returnHeaders is true", async () => {
			const headerEntries = [["x-request-id", "req1"]];
			const mockResponse = {
				statusCode: 200,
				headers: {
					get: vi.fn((key: string) => {
						if (key === "content-length") return "0";
						return null;
					}),
					entries: vi.fn().mockReturnValue(headerEntries)
				},
				body: {
					json: vi.fn().mockResolvedValue({})
				}
			};
			(request as Mock)
				.mockResolvedValueOnce(mockResponse)
				.mockResolvedValueOnce(mockResponse);

			const result: any = await deleteAttachments(["attach_1", "attach_2"], true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
			expect(Array.isArray(result.result)).toBe(true);
			expect(result.result).toHaveLength(2);
		});

		it("should throw and propagate errors from individual deletes", async () => {
			(request as Mock).mockResolvedValueOnce(createMockDeleteResponse(404, "0"));

			await expect(deleteAttachments(["bad_id"])).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});
	});

	describe("deleteRecordAttachments", () => {
		it("should return empty array when no attachments exist", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: { json: vi.fn().mockResolvedValue({ result: [] }) }
			});

			const result = await deleteRecordAttachments("incident", "inc_123");

			expect(result).toEqual([]);
		});

		it("should return { result: [], headers: {} } when no attachments and returnHeaders is true", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: { json: vi.fn().mockResolvedValue({ result: [] }) }
			});

			const result: any = await deleteRecordAttachments("incident", "inc_123", true);

			expect(result).toEqual({ result: [], headers: {} });
		});

		it("should query attachments with correct table and record sys_id", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: { json: vi.fn().mockResolvedValue({ result: [] }) }
			});

			await deleteRecordAttachments("incident", "inc_456");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/attachment");
			expect(calledUrl).toContain("incident");
			expect(calledUrl).toContain("inc_456");
		});

		it("should use GET method when querying attachments", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: { json: vi.fn().mockResolvedValue({ result: [] }) }
			});

			await deleteRecordAttachments("incident", "inc_123");

			const calledOptions = (request as Mock).mock.calls[0][1];
			expect(calledOptions.method).toBe("GET");
		});

		it("should find attachments and call deleteAttachments for each", async () => {
			const attachments = [
				{ sys_id: "att_1" },
				{ sys_id: "att_2" }
			];
			// First call: GET list of attachments
			(request as Mock)
				.mockResolvedValueOnce({
					statusCode: 200,
					headers: { get: vi.fn().mockReturnValue(null) },
					body: { json: vi.fn().mockResolvedValue({ result: attachments }) }
				})
				// Second call: DELETE att_1
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"))
				// Third call: DELETE att_2
				.mockResolvedValueOnce(createMockDeleteResponse(204, "0"));

			const result = await deleteRecordAttachments("incident", "inc_123");

			expect(request).toHaveBeenCalledTimes(3);
			expect(result).toEqual([{}, {}]);
		});

		it("should throw on 4xx when querying attachments", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 403,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: { json: vi.fn().mockResolvedValue({ error: "Forbidden" }) }
			});

			await expect(
				deleteRecordAttachments("incident", "inc_123")
			).rejects.toThrow("ServiceNow API error: 403");
		});
	});
});
