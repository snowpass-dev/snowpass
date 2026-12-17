/**
 * ServiceNow Table API - PUT operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { tableResultOrThrow } from "../../utils/snowError.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Replace a record in a ServiceNow table (PUT)
 * PUT replaces the entire record with the provided data
 *
 * @param table - The table name
 * @param sysId - The sys_id of the record to replace
 * @param data - The complete data to replace the record with
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data
 */
export async function replaceTableRecord(
	table: string,
	sysId: string,
	data: Record<string, any>,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/table/${table}/${sysId}`, baseUrl);
			return requestJson(url.toString(), {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(data)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		const responseData = {
			result: tableResultOrThrow(await response.body.json(), response.statusCode)
		};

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
		logger.error("ServiceNow PUT request failed", {
			table,
			sysId,
			data,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Replace multiple records in a ServiceNow table (PUT)
 *
 * @param table - The table name
 * @param replacements - Array of objects with sysId and data properties
 * @param returnHeaders - Whether to return response headers
 * @returns Array of replaced records
 */
export async function replaceTableRecords(
	table: string,
	replacements: Array<{ sysId: string; data: Record<string, any> }>,
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(replacements) || replacements.length === 0) {
		throw new Error("Replacements must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	// Process records in batches to avoid overwhelming the API
	const batchSize = 50;
	for (let i = 0; i < replacements.length; i += batchSize) {
		const batch = replacements.slice(i, i + batchSize);

		try {
			for (const replacement of batch) {
				const response = await replaceTableRecord(
					table,
					replacement.sysId,
					replacement.data,
					returnHeaders,
					instanceUrl
				);

				if (returnHeaders) {
					results.push(response.result);
					// Merge headers from each response
					for (const [key, value] of Object.entries(response.headers)) {
						allHeaders.set(key, value);
					}
				} else {
					results.push(response);
				}
			}
		} catch (error) {
			logger.error("ServiceNow batch PUT request failed", {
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
			headers: Object.fromEntries(allHeaders)
		};
	} else {
		return results;
	}
}
