/**
 * ServiceNow Table API - POST operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { tableResultOrThrow } from "../../utils/snowError.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Create a record in a ServiceNow table
 *
 * @param table - The table name
 * @param data - The data to be posted
 * @param params - Optional query parameters
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data
 */
export async function createTableRecord(
	table: string,
	data: Record<string, any>,
	params?: Record<string, string>,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/table/${table}`, baseUrl);
			if (params) {
				Object.entries(params).forEach(([key, value]) => {
					url.searchParams.append(key, value);
				});
			}
			return requestJson(url.toString(), {
				method: "POST",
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
		logger.error("ServiceNow POST request failed", {
			table,
			data,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Create multiple records in a ServiceNow table
 *
 * @param table - The table name
 * @param records - Array of records to create
 * @param params - Optional query parameters
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data
 */
export async function createTableRecords(
	table: string,
	records: Record<string, any>[],
	params?: Record<string, string>,
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(records) || records.length === 0) {
		throw new Error("Records must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	const batchSize = 50;
	for (let i = 0; i < records.length; i += batchSize) {
		const batch = records.slice(i, i + batchSize);

		try {
			for (const record of batch) {
				const response = await createTableRecord(
					table,
					record,
					params,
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
			logger.error("ServiceNow batch POST request failed", {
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
