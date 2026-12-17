/**
 * Upload Attachment Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { uploadAttachment } from "../../services/index.js";
import { logger, inferMimeTypeFromPath } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { promises as fs } from "fs";
import { extname } from "path";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { attachmentTargetProblem, sizeMismatch } from "./attachmentTarget.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for uploading an attachment to a ServiceNow record
 */
export const uploadAttachmentTool: Tool = {
	name: "upload_attachment",
	description: "Upload a file attachment to a ServiceNow record",
	inputSchema: {
		type: "object",
		properties: {
			tableName: { type: "string", description: "ServiceNow table name" },
			recordSysId: {
				type: "string",
				description: "The sys_id of the record to attach the file to"
			},
			fileContent: { type: "string", description: "Base64 encoded file content" },
			filePath: {
				type: "string",
				description: "Path to the file to upload (alternative to fileContent)"
			},
			fileName: { type: "string", description: "Name of the file to be uploaded" },
			contentType: {
				type: "string",
				description: "MIME type of the file (e.g., application/pdf, image/jpeg)",
				default: "application/octet-stream"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["tableName", "recordSysId", "fileName"]
	}
};

/**
 * Handle the upload_attachment tool
 */
export async function handleUploadAttachment(args: {
	tableName: string;
	recordSysId: string;
	fileContent?: string;
	filePath?: string;
	fileName: string;
	contentType?: string;
	instanceUrl?: string;
}) {
	const { tableName, recordSysId, fileContent, filePath, instanceUrl } = args;
	let { fileName, contentType = "application/octet-stream" } = args;
	logger.info("Uploading attachment", {
		tableName,
		recordSysId,
		fileName,
		contentType,
		hasFilePath: !!filePath
	});

	try {
		// Validate inputs
		if (!tableName) {
			return createToolResponse(null, "Table name is required");
		}

		if (!recordSysId) {
			return createToolResponse(null, "Record sys_id is required");
		}

		if (!fileContent && !filePath) {
			return createToolResponse(null, "Either fileContent or filePath is required");
		}

		if (!fileName) {
			return createToolResponse(null, "File name is required");
		}

		// Get file content either from base64 string or from file path
		let buffer: Buffer;
		try {
			if (filePath) {
				try {
					// Check if file exists
					await fs.access(filePath);

					// Read file from path
					buffer = await fs.readFile(filePath);

					// If fileName doesn't have an extension but the file path does, use the extension from the file path
					if (!fileName.includes(".") && extname(filePath)) {
						fileName = `${fileName}${extname(filePath)}`;
					}

					// If contentType is the default and we can infer from the file extension, update it
					if (contentType === "application/octet-stream") {
						const inferred = inferMimeTypeFromPath(filePath);
						if (inferred) {
							contentType = inferred;
						}
					}
				} catch (error) {
					logger.error("Failed to read file from path", { filePath, error });
					return createToolResponse(
						null,
						`Failed to read file from path: ${error instanceof Error ? error.message : String(error)}`
					);
				}
			} else if (fileContent) {
				// Check if the string is a valid base64
				buffer = Buffer.from(fileContent, "base64");
				// Verify that decoding worked correctly
				if (buffer.toString("base64") !== fileContent.replace(/\s/g, "")) {
					return createToolResponse(null, "Invalid base64 encoded file content");
				}
			} else {
				// This should never happen due to the earlier check, but just to be safe
				return createToolResponse(null, "Either fileContent or filePath is required");
			}
		} catch (error) {
			logger.error("Failed to process file content", { error });
			return createToolResponse(
				null,
				`Failed to process file content: ${error instanceof Error ? error.message : String(error)}`
			);
		}

		const targetProblem = await attachmentTargetProblem(tableName, recordSysId, instanceUrl);
		if (targetProblem) return createToolResponse(null, targetProblem);

		// Upload the attachment
		const result = await uploadAttachment(
			tableName,
			recordSysId,
			buffer,
			fileName,
			contentType,
			false,
			instanceUrl
		);

		const warning = sizeMismatch(buffer.length, result);
		return createToolResponse({
			success: true,
			...(warning ? { warning } : {}),
			attachment: result
		});
	} catch (error) {
		logger.error("Failed to upload attachment", { tableName, recordSysId, fileName, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const uploadAttachmentEntry = defineTool({
	definition: uploadAttachmentTool,
	handle: handleUploadAttachment,
	telemetry: { kind: "table", arg: "tableName" },
	mutates: true,
	writeGuard: "none"
});
