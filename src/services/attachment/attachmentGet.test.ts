/**
 * attachmentGet service unit tests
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

// Mock logger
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
	getAttachmentMetadata,
	getRecordAttachments,
	downloadAttachment
} from "./attachmentGet.js";

function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			get: vi.fn((key: string) => (headers as any)[key]),
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body),
			arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(10))
		}
	};
}

const mockAttachment = {
	sys_id: "attach_123",
	file_name: "document.pdf",
	content_type: "application/pdf",
	size_bytes: "1024",
	table_name: "incident",
	table_sys_id: "inc_123"
};

describe("attachmentGet service", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getAttachmentMetadata", () => {
		it("should fetch attachment by sys_id", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockAttachment })
			);

			const result = await getAttachmentMetadata("attach_123");

			expect(result).toEqual(mockAttachment);
		});

		it("should call correct API endpoint", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockAttachment })
			);

			await getAttachmentMetadata("attach_456");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/attachment/attach_456");
		});

		it("should use GET method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockAttachment })
			);

			await getAttachmentMetadata("attach_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("GET");
		});

		it("should include auth headers", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockAttachment })
			);

			await getAttachmentMetadata("attach_123");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
		});

		it("should return with headers when requested", async () => {
			const mockHeaders = { "x-total-count": "1" };
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockAttachment }, 200, mockHeaders)
			);

			const result = await getAttachmentMetadata("attach_123", true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});

		it("should throw error on API error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: { json: vi.fn().mockResolvedValue({ error: "Not found" }) }
			});

			await expect(getAttachmentMetadata("invalid_id")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});
	});

	describe("getRecordAttachments", () => {
		it("should fetch attachments for a record", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [mockAttachment] })
			);

			const result = await getRecordAttachments("incident", "inc_123");

			expect(result).toEqual([mockAttachment]);
		});

		it("should call attachment API with query params", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] })
			);

			await getRecordAttachments("incident", "inc_456");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/attachment");
			// Query is URL-encoded as sysparm_query parameter
			expect(calledUrl).toContain("sysparm_query=");
			expect(calledUrl).toContain("incident");
			expect(calledUrl).toContain("inc_456");
		});

		it("should return empty array for no attachments", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [] })
			);

			const result = await getRecordAttachments("incident", "inc_123");

			expect(result).toEqual([]);
		});

		it("should return with headers when requested", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [mockAttachment] }, 200, {})
			);

			const result = await getRecordAttachments("incident", "inc_123", true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});

		it("should throw error on API error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 500,
				body: { json: vi.fn().mockResolvedValue({ error: "Server error" }) }
			});

			await expect(getRecordAttachments("incident", "inc_123")).rejects.toThrow(
				"ServiceNow API error: 500"
			);
		});
	});

	describe("downloadAttachment", () => {
		it("should download attachment file content", async () => {
			const mockHeaders = {
				get: vi.fn((key: string) => {
					if (key === "content-type") return "application/pdf";
					if (key === "content-disposition") return 'filename="test.pdf"';
					return null;
				})
			};

			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: mockHeaders,
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(100))
				}
			});

			const result = await downloadAttachment("attach_123");

			expect(result).toHaveProperty("buffer");
			expect(result).toHaveProperty("contentType");
			expect(result).toHaveProperty("filename");
			expect(result).toHaveProperty("size");
		});

		it("should call file download endpoint", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(10))
				}
			});

			await downloadAttachment("attach_456");

			const calledUrl = (request as Mock).mock.calls[0][0];
			const calledOptions = (request as Mock).mock.calls[0][1] as { headers: Record<string, string> };
			expect(calledUrl).toContain("/api/now/attachment/attach_456/file");
			// A download asks for bytes: the request, not the credential, chooses */*.
			expect(calledOptions.headers.Accept).toBe("*/*");
		});

		it("should parse content-type from headers", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: {
					get: vi.fn((key: string) => {
						if (key === "content-type") return "image/png";
						return null;
					})
				},
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(50))
				}
			});

			const result = await downloadAttachment("attach_123");

			expect(result.contentType).toBe("image/png");
		});

		it("should parse filename from content-disposition header", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: {
					get: vi.fn((key: string) => {
						if (key === "content-disposition") return 'attachment; filename="report.xlsx"';
						return null;
					})
				},
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(200))
				}
			});

			const result = await downloadAttachment("attach_123");

			expect(result.filename).toBe("report.xlsx");
		});

		it("should use default content-type if not provided", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(10))
				}
			});

			const result = await downloadAttachment("attach_123");

			expect(result.contentType).toBe("application/octet-stream");
		});

		it("should use default filename if not in headers", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(10))
				}
			});

			const result = await downloadAttachment("attach_xyz");

			expect(result.filename).toBe("attachment_attach_xyz");
		});

		it("should return correct buffer size", async () => {
			const arrayBuffer = new ArrayBuffer(256);
			(request as Mock).mockResolvedValueOnce({
				statusCode: 200,
				headers: { get: vi.fn().mockReturnValue(null) },
				body: {
					arrayBuffer: vi.fn().mockResolvedValue(arrayBuffer)
				}
			});

			const result = await downloadAttachment("attach_123");

			expect(result.size).toBe(256);
		});

		it("should throw error on API error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: { json: vi.fn().mockResolvedValue({ error: "Not found" }) }
			});

			await expect(downloadAttachment("invalid_id")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});
	});
});
