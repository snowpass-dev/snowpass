/**
 * ServiceNow Attachment API - POST operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Upload an attachment to a ServiceNow record
 *
 * @param tableName - The table name
 * @param recordSysId - The sys_id of the record
 * @param fileContent - The file content as a Buffer
 * @param fileName - The file name
 * @param contentType - The content type of the file
 * @param returnHeaders - Whether to return response headers
 * @returns The created attachment metadata
 */
export async function uploadAttachment(
	tableName: string,
	recordSysId: string,
	fileContent: Buffer,
	fileName: string,
	contentType: string = "application/octet-stream",
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment/file`, baseUrl);
			url.searchParams.append("table_name", tableName);
			url.searchParams.append("table_sys_id", recordSysId);
			url.searchParams.append("file_name", fileName);
			return request(url.toString(), {
				method: "POST",
				headers: {
					...authHeaders,
					"Content-Type": contentType,
					Accept: "application/json"
				},
				body: fileContent
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		const responseData = (await response.body.json()) as any;

		// Return the appropriate structure based on whether headers are requested
		if (returnHeaders) {
			return {
				result: responseData.result,
				headers: response.headers
			};
		} else {
			return responseData.result;
		}
	} catch (error) {
		logger.error("ServiceNow upload attachment request failed", {
			tableName,
			recordSysId,
			fileName,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Upload multiple attachments to a ServiceNow record
 *
 * @param tableName - The table name
 * @param recordSysId - The sys_id of the record
 * @param files - Array of file objects with content, name, and contentType
 * @param returnHeaders - Whether to return response headers
 * @returns Array of created attachment metadata
 */
export async function uploadAttachments(
	tableName: string,
	recordSysId: string,
	files: Array<{
		content: Buffer;
		name: string;
		contentType?: string;
	}>,
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(files) || files.length === 0) {
		throw new Error("Files must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	// Upload files one by one
	for (const file of files) {
		try {
			const response = await uploadAttachment(
				tableName,
				recordSysId,
				file.content,
				file.name,
				file.contentType || "application/octet-stream",
				returnHeaders,
				instanceUrl
			);

			if (returnHeaders) {
				results.push(response.result);
				// Merge headers from each response
				// Convert Headers object to entries that can be iterated
				for (const [key, value] of response.headers.entries()) {
					allHeaders.set(key, value);
				}
			} else {
				results.push(response);
			}
		} catch (error) {
			logger.error("ServiceNow upload attachment failed", {
				tableName,
				recordSysId,
				fileName: file.name,
				error: getErrorMessage(error)
			});
			throw error;
		}
	}

	if (returnHeaders) {
		return {
			result: results,
			headers: Object.fromEntries(allHeaders.entries())
		};
	} else {
		return results;
	}
}
