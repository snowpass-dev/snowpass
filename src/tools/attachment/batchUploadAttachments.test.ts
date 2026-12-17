import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("fs", () => ({
	promises: {
		access: vi.fn(),
		readFile: vi.fn()
	}
}));

vi.mock("path", async (importOriginal) => {
	const actual = await importOriginal<typeof import("path")>();
	return { ...actual, extname: vi.fn(actual.extname) };
});

vi.mock("../../services/index.js", () => ({
	uploadAttachments: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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

vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

import { uploadAttachments } from "../../services/index.js";
import { promises as fs } from "fs";
import { createToolResponse } from "@utils/toolHelpers.js";
import {
	batchUploadAttachmentsTool,
	handleBatchUploadAttachments
} from "./batchUploadAttachments.js";

const mockAttachmentResult = [
	{
		sys_id: "attach_001",
		file_name: "report.pdf",
		content_type: "application/pdf",
		size_bytes: "2048"
	}
];

describe("batchUploadAttachments tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("batchUploadAttachmentsTool definition", () => {
		it("should have the correct name", () => {
			expect(batchUploadAttachmentsTool.name).toBe("batch_upload_attachments");
		});

		it("should have a description", () => {
			expect(batchUploadAttachmentsTool.description).toBeDefined();
		});

		it("should require tableName, recordSysId, and files", () => {
			expect(batchUploadAttachmentsTool.inputSchema.required).toContain("tableName");
			expect(batchUploadAttachmentsTool.inputSchema.required).toContain("recordSysId");
			expect(batchUploadAttachmentsTool.inputSchema.required).toContain("files");
		});
	});

	describe("handleBatchUploadAttachments", () => {
		it("should return error when tableName is missing", async () => {
			await handleBatchUploadAttachments({
				tableName: "",
				recordSysId: "rec_123",
				files: [{ name: "file.txt", content: Buffer.from("data").toString("base64") }]
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Table name is required");
		});

		it("should return error when recordSysId is missing", async () => {
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "",
				files: [{ name: "file.txt", content: Buffer.from("data").toString("base64") }]
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Record sys_id is required");
		});

		it("should return error when files array is empty", async () => {
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: []
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "At least one file is required");
		});

		it("should upload a single file from base64 content successfully", async () => {
			(uploadAttachments as Mock).mockResolvedValueOnce(mockAttachmentResult);

			const base64Content = Buffer.from("pdf content").toString("base64");
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "report.pdf", content: base64Content, contentType: "application/pdf" }]
			});

			expect(uploadAttachments).toHaveBeenCalledWith(
				"incident",
				"rec_123",
				expect.arrayContaining([
					expect.objectContaining({ name: "report.pdf", contentType: "application/pdf" })
				]),
				false,
				undefined
			);
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, attachments: mockAttachmentResult })
			);
		});

		it("should upload multiple files successfully", async () => {
			const multiResult = [
				{ sys_id: "attach_001", file_name: "file1.txt" },
				{ sys_id: "attach_002", file_name: "file2.txt" }
			];
			(uploadAttachments as Mock).mockResolvedValueOnce(multiResult);

			const base64A = Buffer.from("content a").toString("base64");
			const base64B = Buffer.from("content b").toString("base64");

			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [
					{ name: "file1.txt", content: base64A },
					{ name: "file2.txt", content: base64B }
				]
			});

			expect(uploadAttachments).toHaveBeenCalledWith(
				"incident",
				"rec_123",
				expect.arrayContaining([
					expect.objectContaining({ name: "file1.txt" }),
					expect.objectContaining({ name: "file2.txt" })
				]),
				false,
				undefined
			);
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, attachments: multiResult })
			);
		});

		it("should upload a file from path successfully", async () => {
			(fs.access as Mock).mockResolvedValueOnce(undefined);
			(fs.readFile as Mock).mockResolvedValueOnce(Buffer.from("file data"));
			(uploadAttachments as Mock).mockResolvedValueOnce(mockAttachmentResult);

			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "document", path: "/tmp/document.pdf" }]
			});

			expect(fs.readFile).toHaveBeenCalledWith("/tmp/document.pdf");
			expect(uploadAttachments).toHaveBeenCalledWith(
				"incident",
				"rec_123",
				expect.arrayContaining([
					expect.objectContaining({ name: "document.pdf", contentType: "application/pdf" })
				]),
				false,
				undefined
			);
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true })
			);
		});

		it("should return validation error when file read from path fails", async () => {
			(fs.access as Mock).mockRejectedValueOnce(new Error("ENOENT: no such file"));

			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "missing.txt", path: "/nonexistent/missing.txt" }]
			});

			expect(uploadAttachments).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Validation errors")
			);
		});

		it("should return error when uploadAttachments service throws", async () => {
			(uploadAttachments as Mock).mockRejectedValueOnce(new Error("Network timeout"));

			const base64Content = Buffer.from("test").toString("base64");
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "test.txt", content: base64Content }]
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Network timeout");
		});

		it("should reject files whose base64 content does not round-trip", async () => {
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "bad.txt", content: "!!!not-valid-base64!!!" }]
			});

			expect(uploadAttachments).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("File 1 (bad.txt): Invalid base64 encoded content")
			);
		});

		it("should collect processing failures thrown outside content decoding", async () => {
			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [{ name: "broken.bin", content: 123 as unknown as string }]
			});

			expect(uploadAttachments).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("File 1 (broken.bin): Failed to process file:")
			);
		});

		it("should report each failing file when multiple files are mixed", async () => {
			const good = Buffer.from("good").toString("base64");

			await handleBatchUploadAttachments({
				tableName: "incident",
				recordSysId: "rec_123",
				files: [
					{ name: "first.txt", content: "%%%" },
					{ name: "second.txt", content: good }
				]
			});

			expect(uploadAttachments).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("File 1 (first.txt): Invalid base64 encoded content")
			);
		});
	});
});
