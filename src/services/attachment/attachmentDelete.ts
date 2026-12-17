/**
 * ServiceNow Attachment API - DELETE operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Delete an attachment by sys_id
 *
 * @param sysId - The sys_id of the attachment to delete
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data (usually empty for DELETE)
 */
export async function deleteAttachment(sysId: string, returnHeaders = false, instanceUrl?: string) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment/${sysId}`, baseUrl);
			return request(url.toString(), {
				method: "DELETE",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`ServiceNow API error: ${response.statusCode}`);
		}

		// DELETE usually returns empty response, but try to parse JSON if there is content
		let responseData = {};
		try {
			if (response.headers.get("content-length") !== "0") {
				responseData = await response.body.json();
			}
		} catch (e) {
			// Ignore parsing errors for empty responses
		}

		// Return the appropriate structure based on whether headers are requested
		if (returnHeaders) {
			return {
				result: responseData,
				headers: response.headers
			};
		} else {
			return responseData;
		}
	} catch (error) {
		logger.error("ServiceNow delete attachment request failed", {
			sysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Delete multiple attachments by sys_ids
 *
 * @param sysIds - Array of attachment sys_ids to delete
 * @param returnHeaders - Whether to return response headers
 * @returns Array of results (usually empty objects for DELETE)
 */
export async function deleteAttachments(
	sysIds: string[],
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(sysIds) || sysIds.length === 0) {
		throw new Error("SysIds must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	for (const sysId of sysIds) {
		try {
			const response: any = await deleteAttachment(sysId, returnHeaders, instanceUrl);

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
			logger.error("ServiceNow delete attachment failed", {
				sysId,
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

/**
 * Delete all attachments for a record
 *
 * @param tableName - The table name
 * @param recordSysId - The sys_id of the record
 * @param returnHeaders - Whether to return response headers
 * @returns Array of results (usually empty objects for DELETE)
 */
export async function deleteRecordAttachments(
	tableName: string,
	recordSysId: string,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment`, baseUrl);
			url.searchParams.append(
				"sysparm_query",
				`table_name=${tableName}^table_sys_id=${recordSysId}`
			);
			url.searchParams.append("sysparm_fields", "sys_id");
			return request(url.toString(), {
				method: "GET",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`ServiceNow API error: ${response.statusCode}`);
		}

		const data = (await response.body.json()) as any;
		const attachments = data.result || [];

		if (attachments.length === 0) {
			return returnHeaders ? { result: [], headers: {} } : [];
		}

		const sysIds = attachments.map((attachment: any) => attachment.sys_id);
		return await deleteAttachments(sysIds, returnHeaders, instanceUrl);
	} catch (error) {
		logger.error("ServiceNow delete record attachments request failed", {
			tableName,
			recordSysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
