/**
 * attachmentPost service unit tests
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
import { uploadAttachment, uploadAttachments } from "./attachmentPost.js";

function createMockResponse(body: unknown, statusCode = 201, headers = {}) {
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			entries: vi.fn().mockReturnValue(Object.entries(headers)),
			...headers
		},
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

const mockCreatedAttachment = {
	sys_id: "attach_123",
	file_name: "document.pdf",
	content_type: "application/pdf",
	size_bytes: "1024",
	table_name: "incident",
	table_sys_id: "inc_123"
};

describe("attachmentPost service", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("uploadAttachment", () => {
		it("should upload file and return attachment metadata", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("test content");
			const result = await uploadAttachment(
				"incident",
				"inc_123",
				buffer,
				"test.txt",
				"text/plain"
			);

			expect(result).toEqual(mockCreatedAttachment);
		});

		it("should call correct API endpoint with query params", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("content");
			await uploadAttachment("incident", "inc_456", buffer, "file.pdf", "application/pdf");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/attachment/file");
			expect(calledUrl).toContain("table_name=incident");
			expect(calledUrl).toContain("table_sys_id=inc_456");
			expect(calledUrl).toContain("file_name=file.pdf");
		});

		it("should use POST method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("test");
			await uploadAttachment("incident", "inc_123", buffer, "test.txt");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("POST");
		});

		it("should send binary content in body", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("file content");
			await uploadAttachment("incident", "inc_123", buffer, "test.txt");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.body).toEqual(buffer);
		});

		it("should set content-type header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("test");
			await uploadAttachment("incident", "inc_123", buffer, "image.png", "image/png");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("image/png");
		});

		it("should use default content-type when not specified", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("test");
			await uploadAttachment("incident", "inc_123", buffer, "unknown.bin");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("application/octet-stream");
		});

		it("should include auth headers", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const buffer = Buffer.from("test");
			await uploadAttachment("incident", "inc_123", buffer, "test.txt");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
		});

		it("should return with headers when requested", async () => {
			const mockHeaders = { "x-request-id": "req_123" };
			(request as Mock).mockResolvedValueOnce({
				statusCode: 201,
				headers: {
					entries: vi.fn().mockReturnValue(Object.entries(mockHeaders)),
					...mockHeaders
				},
				body: { json: vi.fn().mockResolvedValue({ result: mockCreatedAttachment }) }
			});

			const buffer = Buffer.from("test");
			const result = await uploadAttachment("incident", "inc_123", buffer, "test.txt", "text/plain", true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});

		it("should throw error on API error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 400,
				body: { json: vi.fn().mockResolvedValue({ error: "Invalid file" }) }
			});

			const buffer = Buffer.from("test");
			await expect(
				uploadAttachment("incident", "inc_123", buffer, "test.txt")
			).rejects.toThrow("ServiceNow API error: 400");
		});
	});

	describe("uploadAttachments", () => {
		it("should upload multiple files", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ result: { ...mockCreatedAttachment, file_name: "file1.txt" } }))
				.mockResolvedValueOnce(createMockResponse({ result: { ...mockCreatedAttachment, file_name: "file2.txt" } }));

			const files = [
				{ content: Buffer.from("content1"), name: "file1.txt" },
				{ content: Buffer.from("content2"), name: "file2.txt" }
			];

			const result = await uploadAttachments("incident", "inc_123", files);

			expect(result).toHaveLength(2);
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw error for empty files array", async () => {
			await expect(
				uploadAttachments("incident", "inc_123", [])
			).rejects.toThrow("Files must be a non-empty array");
		});

		it("should use content type from file when provided", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const files = [
				{ content: Buffer.from("content"), name: "image.jpg", contentType: "image/jpeg" }
			];

			await uploadAttachments("incident", "inc_123", files);

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("image/jpeg");
		});

		it("should use default content type when not provided", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockCreatedAttachment })
			);

			const files = [{ content: Buffer.from("content"), name: "unknown.bin" }];

			await uploadAttachments("incident", "inc_123", files);

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers["Content-Type"]).toBe("application/octet-stream");
		});

		it("should stop and throw on first error", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ result: mockCreatedAttachment }))
				.mockResolvedValueOnce({
					statusCode: 400,
					body: { json: vi.fn().mockResolvedValue({ error: "Upload failed" }) }
				});

			const files = [
				{ content: Buffer.from("ok"), name: "file1.txt" },
				{ content: Buffer.from("fail"), name: "file2.txt" },
				{ content: Buffer.from("skip"), name: "file3.txt" }
			];

			await expect(uploadAttachments("incident", "inc_123", files)).rejects.toThrow();

			// Only two calls made (stopped after second failed)
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should return with headers when requested", async () => {
			const mockHeaders = new Map([["x-request-id", "req_123"]]);
			(request as Mock).mockResolvedValueOnce({
				statusCode: 201,
				headers: {
					entries: vi.fn().mockReturnValue(mockHeaders.entries())
				},
				body: { json: vi.fn().mockResolvedValue({ result: mockCreatedAttachment }) }
			});

			const files = [{ content: Buffer.from("test"), name: "file.txt" }];
			const result = await uploadAttachments("incident", "inc_123", files, true);

			expect(result).toHaveProperty("result");
			expect(result).toHaveProperty("headers");
		});
	});
});
