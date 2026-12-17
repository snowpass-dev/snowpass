/**
 * Attachment Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { uploadAttachmentEntry } from "./uploadAttachment.js";
import { batchUploadAttachmentsEntry } from "./batchUploadAttachments.js";
import { getAttachmentMetadataEntry } from "./getAttachmentMetadata.js";

export const attachmentToolset: Toolset = {
	id: "attachment",
	description: "File upload and attachment metadata",
	defaultEnabled: true,
	tools: [uploadAttachmentEntry, batchUploadAttachmentsEntry, getAttachmentMetadataEntry]
};
