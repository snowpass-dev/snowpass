/**
 * ServiceNow Table API - DELETE operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { describeServiceNowError } from "../../utils/snowError.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Delete a record from a ServiceNow table
 *
 * @param table - The table name
 * @param sysId - The sys_id of the record to delete
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data (usually empty for DELETE)
 */
export async function deleteTableRecord(
	table: string,
	sysId: string,
	returnHeaders = false,
	instanceUrl?: string,
	params?: Record<string, string>
) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/table/${table}/${sysId}`, baseUrl);
			Object.entries(params ?? {}).forEach(([key, value]) =>
				url.searchParams.set(key, value)
			);
			return requestJson(url.toString(), {
				method: "DELETE",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(await describeServiceNowError(response));
		}

		// DELETE usually returns empty response, but try to parse JSON if there is content
		let responseData: any = {};
		try {
			if (response?.headers?.get("content-length") !== "0") {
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
		logger.error("ServiceNow DELETE request failed", {
			table,
			sysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Delete multiple records from a ServiceNow table
 *
 * @param table - The table name
 * @param sysIds - Array of sys_ids to delete
 * @param returnHeaders - Whether to return response headers
 * @returns Array of results (usually empty objects for DELETE)
 */
export async function deleteTableRecords(
	table: string,
	sysIds: string[],
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(sysIds) || sysIds.length === 0) {
		throw new Error("SysIds must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	const batchSize = 50;
	for (let i = 0; i < sysIds.length; i += batchSize) {
		const batch = sysIds.slice(i, i + batchSize);

		try {
			for (const sysId of batch) {
				const response: any = await deleteTableRecord(
					table,
					sysId,
					returnHeaders,
					instanceUrl
				);

				if (returnHeaders) {
					results.push(response.result);
					// Merge headers from each response
					// Convert Headers object to entries that can be iterated
					for (const [key, value] of response?.headers?.entries()) {
						allHeaders.set(key, value);
					}
				} else {
					results.push(response);
				}
			}
		} catch (error) {
			logger.error("ServiceNow batch DELETE request failed", {
				table,
				batchIndex: i,
				batchSize,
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
