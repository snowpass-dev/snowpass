import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	getAttachmentMetadata: vi.fn(),
	getRecordAttachments: vi.fn()
}));

vi.mock("../../utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

import { getAttachmentMetadata, getRecordAttachments } from "../../services/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import {
	getAttachmentMetadataTool,
	handleGetAttachmentMetadata
} from "./getAttachmentMetadata.js";

const mockAttachment = {
	sys_id: "attach_abc123",
	file_name: "report.pdf",
	content_type: "application/pdf",
	size_bytes: "2048",
	size_compressed: "1024",
	table_name: "incident",
	table_sys_id: "inc_456",
	sys_created_on: "2024-01-01 00:00:00",
	sys_created_by: "admin"
};

const mockAttachmentList = [
	{
		sys_id: "attach_1",
		file_name: "file1.txt",
		content_type: "text/plain",
		size_bytes: "512",
		size_compressed: "256",
		sys_created_on: "2024-01-01 00:00:00",
		sys_created_by: "admin"
	},
	{
		sys_id: "attach_2",
		file_name: "file2.png",
		content_type: "image/png",
		size_bytes: "4096",
		size_compressed: "2048",
		sys_created_on: "2024-01-02 00:00:00",
		sys_created_by: "user1"
	}
];

describe("getAttachmentMetadata tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("getAttachmentMetadataTool definition", () => {
		it("should have the correct name", () => {
			expect(getAttachmentMetadataTool.name).toBe("get_attachment_metadata");
		});

		it("should have a description", () => {
			expect(getAttachmentMetadataTool.description).toBeDefined();
		});

		it("should have no required fields", () => {
			expect(getAttachmentMetadataTool.inputSchema.required).toBeUndefined();
		});
	});

	describe("handleGetAttachmentMetadata", () => {
		it("should return validation error when attachmentSysId and tableName are both provided", async () => {
			await handleGetAttachmentMetadata({
				attachmentSysId: "attach_abc123",
				tableName: "incident"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("EITHER attachmentSysId OR")
			);
			expect(getAttachmentMetadata).not.toHaveBeenCalled();
			expect(getRecordAttachments).not.toHaveBeenCalled();
		});

		it("should return validation error when attachmentSysId and recordSysId are both provided", async () => {
			await handleGetAttachmentMetadata({
				attachmentSysId: "attach_abc123",
				recordSysId: "inc_456"
			});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("EITHER attachmentSysId OR")
			);
			expect(getAttachmentMetadata).not.toHaveBeenCalled();
			expect(getRecordAttachments).not.toHaveBeenCalled();
		});

		it("should call getAttachmentMetadata when attachmentSysId is provided alone", async () => {
			(getAttachmentMetadata as Mock).mockResolvedValueOnce(mockAttachment);

			await handleGetAttachmentMetadata({ attachmentSysId: "attach_abc123" });

			expect(getAttachmentMetadata).toHaveBeenCalledWith("attach_abc123", false, undefined);
			expect(getRecordAttachments).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					attachment: expect.objectContaining({
						sys_id: mockAttachment.sys_id,
						file_name: mockAttachment.file_name
					})
				})
			);
		});

		it("should return full details by default when attachmentSysId is provided", async () => {
			(getAttachmentMetadata as Mock).mockResolvedValueOnce(mockAttachment);

			await handleGetAttachmentMetadata({ attachmentSysId: "attach_abc123" });

			expect(createToolResponse).toHaveBeenCalledWith({
				attachment: {
					sys_id: mockAttachment.sys_id,
					file_name: mockAttachment.file_name,
					content_type: mockAttachment.content_type,
					size_bytes: mockAttachment.size_bytes,
					size_compressed: mockAttachment.size_compressed,
					table_name: mockAttachment.table_name,
					table_sys_id: mockAttachment.table_sys_id,
					sys_created_on: mockAttachment.sys_created_on,
					sys_created_by: mockAttachment.sys_created_by
				}
			});
		});

		it("should return minimal fields when includeDetails is false and attachmentSysId is provided", async () => {
			(getAttachmentMetadata as Mock).mockResolvedValueOnce(mockAttachment);

			await handleGetAttachmentMetadata({
				attachmentSysId: "attach_abc123",
				includeDetails: false
			});

			expect(createToolResponse).toHaveBeenCalledWith({
				attachment: {
					sys_id: mockAttachment.sys_id,
					file_name: mockAttachment.file_name,
					table_name: mockAttachment.table_name,
					table_sys_id: mockAttachment.table_sys_id
				}
			});
		});

		it("should call getRecordAttachments when tableName and recordSysId are provided", async () => {
			(getRecordAttachments as Mock).mockResolvedValueOnce(mockAttachmentList);

			await handleGetAttachmentMetadata({
				tableName: "incident",
				recordSysId: "inc_456"
			});

			expect(getRecordAttachments).toHaveBeenCalledWith("incident", "inc_456", false, undefined);
			expect(getAttachmentMetadata).not.toHaveBeenCalled();
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					attachments: expect.any(Array),
					count: 2,
					tableName: "incident",
					recordSysId: "inc_456"
				})
			);
		});

		it("should return full details for record attachments by default", async () => {
			(getRecordAttachments as Mock).mockResolvedValueOnce(mockAttachmentList);

			await handleGetAttachmentMetadata({
				tableName: "incident",
				recordSysId: "inc_456"
			});

			const call = (createToolResponse as Mock).mock.calls[0][0];
			expect(call.attachments[0]).toEqual({
				sys_id: "attach_1",
				file_name: "file1.txt",
				content_type: "text/plain",
				size_bytes: "512",
				size_compressed: "256",
				sys_created_on: "2024-01-01 00:00:00",
				sys_created_by: "admin"
			});
		});

		it("should return minimal fields for record attachments when includeDetails is false", async () => {
			(getRecordAttachments as Mock).mockResolvedValueOnce(mockAttachmentList);

			await handleGetAttachmentMetadata({
				tableName: "incident",
				recordSysId: "inc_456",
				includeDetails: false
			});

			const call = (createToolResponse as Mock).mock.calls[0][0];
			expect(call.attachments[0]).toEqual({
				sys_id: "attach_1",
				file_name: "file1.txt"
			});
		});

		it("should return validation error when neither identifier is provided", async () => {
			await handleGetAttachmentMetadata({});

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Must provide either attachmentSysId OR both tableName and recordSysId")
			);
			expect(getAttachmentMetadata).not.toHaveBeenCalled();
			expect(getRecordAttachments).not.toHaveBeenCalled();
		});

		it("should return validation error when tableName is provided but recordSysId is missing", async () => {
			await handleGetAttachmentMetadata({ tableName: "incident" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Must provide either attachmentSysId OR both tableName and recordSysId")
			);
			expect(getRecordAttachments).not.toHaveBeenCalled();
		});

		it("should return validation error when recordSysId is provided but tableName is missing", async () => {
			await handleGetAttachmentMetadata({ recordSysId: "inc_456" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Must provide either attachmentSysId OR both tableName and recordSysId")
			);
			expect(getRecordAttachments).not.toHaveBeenCalled();
		});

		it("should handle service error from getAttachmentMetadata", async () => {
			(getAttachmentMetadata as Mock).mockRejectedValueOnce(new Error("Attachment not found"));

			await handleGetAttachmentMetadata({ attachmentSysId: "nonexistent" });

			expect(createToolResponse).toHaveBeenCalledWith(null, "Attachment not found");
		});

		it("should handle service error from getRecordAttachments", async () => {
			(getRecordAttachments as Mock).mockRejectedValueOnce(new Error("Table not found"));

			await handleGetAttachmentMetadata({
				tableName: "nonexistent_table",
				recordSysId: "rec_123"
			});

			expect(createToolResponse).toHaveBeenCalledWith(null, "Table not found");
		});
	});
});
