/**
 * Get Attachment Metadata Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getAttachmentMetadata, getRecordAttachments } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for retrieving attachment metadata
 */
export const getAttachmentMetadataTool: Tool = {
	name: "get_attachment_metadata",
	description:
		"Retrieve metadata of attachments from ServiceNow for verification or display purposes",
	inputSchema: {
		type: "object",
		properties: {
			attachmentSysId: {
				type: "string",
				description:
					"The sys_id of a specific attachment to retrieve (provide EITHER this OR both tableName and recordSysId)"
			},
			tableName: {
				type: "string",
				description:
					"ServiceNow table name (required WITH recordSysId if attachmentSysId is not provided)"
			},
			recordSysId: {
				type: "string",
				description:
					"The sys_id of the record to get attachments for (required WITH tableName if attachmentSysId is not provided)"
			},
			includeDetails: {
				type: "boolean",
				description: "Whether to include detailed metadata like size, content type, etc.",
				default: true
			},
			instanceUrl: instanceUrlProperty
		}
	}
};

/**
 * Handle the get_attachment_metadata tool
 */
export async function handleGetAttachmentMetadata(args: {
	attachmentSysId?: string;
	tableName?: string;
	recordSysId?: string;
	includeDetails?: boolean;
	instanceUrl?: string;
}) {
	const { attachmentSysId, tableName, recordSysId, includeDetails = true, instanceUrl } = args;

	try {
		// Validation: Check if both options are provided
		if (attachmentSysId && (tableName || recordSysId)) {
			return createToolResponse(
				null,
				"Error: Please provide EITHER attachmentSysId OR (tableName AND recordSysId), not both"
			);
		}

		// Validation: Check if neither complete option is provided
		if (!attachmentSysId && (!tableName || !recordSysId)) {
			return createToolResponse(
				null,
				"Error: Must provide either attachmentSysId OR both tableName and recordSysId"
			);
		}

		let result;

		// Get metadata for a specific attachment
		if (attachmentSysId) {
			logger.info("Getting attachment metadata by sys_id", { attachmentSysId });
			result = await getAttachmentMetadata(attachmentSysId, false, instanceUrl);

			// Format the result for better readability
			if (includeDetails) {
				return createToolResponse({
					attachment: {
						sys_id: result.sys_id,
						file_name: result.file_name,
						content_type: result.content_type,
						size_bytes: result.size_bytes,
						size_compressed: result.size_compressed,
						table_name: result.table_name,
						table_sys_id: result.table_sys_id,
						sys_created_on: result.sys_created_on,
						sys_created_by: result.sys_created_by
					}
				});
			} else {
				return createToolResponse({
					attachment: {
						sys_id: result.sys_id,
						file_name: result.file_name,
						table_name: result.table_name,
						table_sys_id: result.table_sys_id
					}
				});
			}
		}
		// Get all attachments for a record
		else {
			logger.info("Getting record attachments", { tableName, recordSysId });
			result = await getRecordAttachments(tableName!, recordSysId!, false, instanceUrl);

			// Format the results for better readability
			const formattedAttachments = result.map((attachment: any) => {
				if (includeDetails) {
					return {
						sys_id: attachment.sys_id,
						file_name: attachment.file_name,
						content_type: attachment.content_type,
						size_bytes: attachment.size_bytes,
						size_compressed: attachment.size_compressed,
						sys_created_on: attachment.sys_created_on,
						sys_created_by: attachment.sys_created_by
					};
				} else {
					return {
						sys_id: attachment.sys_id,
						file_name: attachment.file_name
					};
				}
			});

			return createToolResponse({
				attachments: formattedAttachments,
				count: formattedAttachments.length,
				tableName,
				recordSysId
			});
		}
	} catch (error) {
		logger.error("Failed to get attachment metadata", {
			attachmentSysId,
			tableName,
			recordSysId,
			error
		});
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const getAttachmentMetadataEntry = defineTool({
	definition: getAttachmentMetadataTool,
	handle: handleGetAttachmentMetadata,
	telemetry: { kind: "table", arg: "tableName" }
});
