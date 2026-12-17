/**
 * ServiceNow Attachment API - Index file
 * Exports all attachment API methods
 */

// GET operations
export {
	getAttachmentMetadata,
	getRecordAttachments,
	downloadAttachment
} from "./attachmentGet.js";

// POST operations
export { uploadAttachment, uploadAttachments } from "./attachmentPost.js";

// DELETE operations
export {
	deleteAttachment,
	deleteAttachments,
	deleteRecordAttachments
} from "./attachmentDelete.js";
