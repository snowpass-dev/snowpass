/**
 * Batch Upload Attachments Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { uploadAttachments } from "../../services/index.js";
import { logger, inferMimeTypeFromPath } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { promises as fs } from "fs";
import { extname } from "path";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { attachmentTargetProblem, sizeMismatch } from "./attachmentTarget.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for uploading multiple attachments to a ServiceNow record
 */
export const batchUploadAttachmentsTool: Tool = {
	name: "batch_upload_attachments",
	description: "Upload multiple file attachments to a ServiceNow record in a single operation",
	inputSchema: {
		type: "object",
		properties: {
			tableName: { type: "string", description: "ServiceNow table name" },
			recordSysId: {
				type: "string",
				description: "The sys_id of the record to attach the files to"
			},
			files: {
				type: "array",
				description: "Array of file objects to upload",
				items: {
					type: "object",
					properties: {
						content: { type: "string", description: "Base64 encoded file content" },
						path: {
							type: "string",
							description: "Path to the file to upload (alternative to content)"
						},
						name: { type: "string", description: "Name of the file to be uploaded" },
						contentType: {
							type: "string",
							description:
								"MIME type of the file (e.g., application/pdf, image/jpeg)",
							default: "application/octet-stream"
						}
					},
					required: ["name"]
				}
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["tableName", "recordSysId", "files"]
	}
};

/**
 * Handle the batch_upload_attachments tool
 */
export async function handleBatchUploadAttachments(args: {
	tableName: string;
	recordSysId: string;
	files: Array<{
		content?: string;
		path?: string;
		name: string;
		contentType?: string;
	}>;
	instanceUrl?: string;
}) {
	const { tableName, recordSysId, files, instanceUrl } = args;
	logger.info("Batch uploading attachments", {
		tableName,
		recordSysId,
		fileCount: files?.length || 0
	});

	try {
		// Validate inputs
		if (!tableName) {
			return createToolResponse(null, "Table name is required");
		}

		if (!recordSysId) {
			return createToolResponse(null, "Record sys_id is required");
		}

		if (!Array.isArray(files) || files.length === 0) {
			return createToolResponse(null, "At least one file is required");
		}

		// Process each file
		const processedFiles: { content: Buffer; name: string; contentType: string }[] = [];
		const errors = [];

		for (let i = 0; i < files.length; i++) {
			const file = files[i];

			if (!file.content && !file.path) {
				errors.push(`File ${i + 1} (${file.name || "unnamed"}): Missing content or path`);
				continue;
			}

			if (!file.name) {
				errors.push(`File ${i + 1}: Missing file name`);
				continue;
			}

			// Get file content either from base64 string or from file path
			try {
				let buffer: Buffer;
				let fileName = file.name;
				let contentType = file.contentType || "application/octet-stream";

				if (file.path) {
					try {
						// Check if file exists
						await fs.access(file.path);

						// Read file from path
						buffer = await fs.readFile(file.path);

						// If fileName doesn't have an extension but the file path does, use the extension from the file path
						if (!fileName.includes(".") && extname(file.path)) {
							fileName = `${fileName}${extname(file.path)}`;
						}

						// If contentType is the default and we can infer from the file extension, update it
						if (contentType === "application/octet-stream") {
							const inferred = inferMimeTypeFromPath(file.path);
							if (inferred) {
								contentType = inferred;
							}
						}
					} catch (error) {
						logger.error(`Failed to read file from path for file ${i + 1}`, {
							name: file.name,
							path: file.path,
							error
						});
						errors.push(
							`File ${i + 1} (${file.name}): Failed to read file from path: ${error instanceof Error ? error.message : String(error)}`
						);
						continue;
					}
				} else if (file.content) {
					// Convert base64 to buffer
					buffer = Buffer.from(file.content, "base64");
					// Verify that decoding worked correctly
					if (buffer.toString("base64") !== file.content.replace(/\s/g, "")) {
						errors.push(`File ${i + 1} (${file.name}): Invalid base64 encoded content`);
						continue;
					}
				} else {
					// This should never happen due to the earlier check, but just to be safe
					errors.push(`File ${i + 1} (${file.name}): Missing content or path`);
					continue;
				}

				processedFiles.push({
					content: buffer,
					name: fileName,
					contentType: contentType
				});
			} catch (error) {
				logger.error(`Failed to process content for file ${i + 1}`, {
					name: file.name,
					error
				});
				errors.push(
					`File ${i + 1} (${file.name}): Failed to process file: ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}

		// If there are errors, return them
		if (errors.length > 0) {
			return createToolResponse(null, `Validation errors:\n${errors.join("\n")}`);
		}

		// If no files were processed successfully, return an error
		if (processedFiles.length === 0) {
			return createToolResponse(null, "No valid files to upload");
		}

		const targetProblem = await attachmentTargetProblem(tableName, recordSysId, instanceUrl);
		if (targetProblem) return createToolResponse(null, targetProblem);

		// Upload the attachments
		const result = await uploadAttachments(
			tableName,
			recordSysId,
			processedFiles,
			false,
			instanceUrl
		);

		const uploaded: unknown[] = Array.isArray(result) ? result : result.result;
		const warnings = uploaded
			.map((attachment, i) => {
				const w = processedFiles[i]
					? sizeMismatch(processedFiles[i].content.length, attachment)
					: undefined;
				return w ? `${processedFiles[i].name}: ${w}` : undefined;
			})
			.filter(Boolean);
		return createToolResponse({
			success: true,
			...(warnings.length ? { warnings } : {}),
			attachments: result,
			count: uploaded.length
		});
	} catch (error) {
		logger.error("Failed to batch upload attachments", { tableName, recordSysId, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const batchUploadAttachmentsEntry = defineTool({
	definition: batchUploadAttachmentsTool,
	handle: handleBatchUploadAttachments,
	telemetry: { kind: "table", arg: "tableName" },
	mutates: true,
	writeGuard: "none"
});
