/**
 * uploadAttachment tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock services
vi.mock("../../services/index.js", () => ({
	uploadAttachment: vi.fn()
}));

// Mock fs
vi.mock("fs", () => ({
	promises: {
		access: vi.fn(),
		readFile: vi.fn()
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
	inferMimeTypeFromPath: vi.fn((filePath: string) => {
		const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
		const map: Record<string, string> = {
			".jpg": "image/jpeg",
			".jpeg": "image/jpeg",
			".png": "image/png",
			".gif": "image/gif",
			".pdf": "application/pdf"
		};
		return map[ext];
	})
}));

// Mock toolHelpers
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) {
			return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		}
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

// Import after mocks are set up
import { uploadAttachment } from "../../services/index.js";
import { promises as fs } from "fs";
import { createToolResponse } from "@utils/toolHelpers.js";
import { uploadAttachmentTool, handleUploadAttachment } from "./uploadAttachment.js";

const mockCreatedAttachment = {
	sys_id: "attach_123",
	file_name: "document.pdf",
	content_type: "application/pdf",
	size_bytes: "1024"
};

describe("uploadAttachment tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("uploadAttachmentTool definition", () => {
		it("should have the correct name", () => {
			expect(uploadAttachmentTool.name).toBe("upload_attachment");
		});

		it("should have a description", () => {
			expect(uploadAttachmentTool.description).toBeDefined();
		});

		it("should require tableName, recordSysId, and fileName", () => {
			expect(uploadAttachmentTool.inputSchema.required).toContain("tableName");
			expect(uploadAttachmentTool.inputSchema.required).toContain("recordSysId");
			expect(uploadAttachmentTool.inputSchema.required).toContain("fileName");
		});

		it("should have optional fileContent and filePath parameters", () => {
			const props = uploadAttachmentTool.inputSchema.properties as Record<string, any>;
			expect(props.fileContent).toBeDefined();
			expect(props.filePath).toBeDefined();
		});
	});

	describe("handleUploadAttachment", () => {
		it("should upload from base64 content successfully", async () => {
			(uploadAttachment as Mock).mockResolvedValueOnce(mockCreatedAttachment);

			const base64Content = Buffer.from("test content").toString("base64");
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "test.txt",
				fileContent: base64Content
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, attachment: mockCreatedAttachment })
			);
		});

		it("should upload from file path successfully", async () => {
			(fs.access as Mock).mockResolvedValueOnce(undefined);
			(fs.readFile as Mock).mockResolvedValueOnce(Buffer.from("file content"));
			(uploadAttachment as Mock).mockResolvedValueOnce(mockCreatedAttachment);

			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "document",
				filePath: "/path/to/file.pdf"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should return error when tableName is missing", async () => {
			await handleUploadAttachment({
				tableName: "",
				recordSysId: "inc_123",
				fileName: "test.txt",
				fileContent: "dGVzdA=="
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Table name is required");
		});

		it("should return error when recordSysId is missing", async () => {
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "",
				fileName: "test.txt",
				fileContent: "dGVzdA=="
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Record sys_id is required");
		});

		it("should return error when both fileContent and filePath are missing", async () => {
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "test.txt"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				"Either fileContent or filePath is required"
			);
		});

		it("should return error when fileName is missing", async () => {
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "",
				fileContent: "dGVzdA=="
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "File name is required");
		});

		it("should pass content type to service", async () => {
			(uploadAttachment as Mock).mockResolvedValueOnce(mockCreatedAttachment);

			const base64Content = Buffer.from("test").toString("base64");
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "image.png",
				fileContent: base64Content,
				contentType: "image/png"
			});

			expect(uploadAttachment).toHaveBeenCalledWith(
				"incident",
				"inc_123",
				expect.any(Buffer),
				"image.png",
				"image/png", false, undefined);
		});

		it("should use default content type when not specified", async () => {
			(uploadAttachment as Mock).mockResolvedValueOnce(mockCreatedAttachment);

			const base64Content = Buffer.from("test").toString("base64");
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "unknown.bin",
				fileContent: base64Content
			});

			expect(uploadAttachment).toHaveBeenCalledWith(
				"incident",
				"inc_123",
				expect.any(Buffer),
				"unknown.bin",
				"application/octet-stream", false, undefined);
		});

		it("should infer content type from file extension", async () => {
			(fs.access as Mock).mockResolvedValueOnce(undefined);
			(fs.readFile as Mock).mockResolvedValueOnce(Buffer.from("fake image"));
			(uploadAttachment as Mock).mockResolvedValueOnce(mockCreatedAttachment);

			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "photo",
				filePath: "/path/to/photo.jpg"
			});

			expect(uploadAttachment).toHaveBeenCalledWith(
				"incident",
				"inc_123",
				expect.any(Buffer),
				"photo.jpg",
				"image/jpeg", false, undefined);
		});

		it("should handle file read errors", async () => {
			(fs.access as Mock).mockRejectedValueOnce(new Error("File not found"));

			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "missing.txt",
				filePath: "/nonexistent/path.txt"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Failed to read file")
			);
		});

		it("should handle API errors", async () => {
			(uploadAttachment as Mock).mockRejectedValueOnce(new Error("Upload failed"));

			const base64Content = Buffer.from("test").toString("base64");
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "test.txt",
				fileContent: base64Content
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Upload failed");
		});

		it("should return error for invalid base64 content", async () => {
			await handleUploadAttachment({
				tableName: "incident",
				recordSysId: "inc_123",
				fileName: "test.txt",
				fileContent: "not valid base64!!!"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				"Invalid base64 encoded file content"
			);
		});
	});
});
