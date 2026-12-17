/**
 * ServiceNow Table API - PATCH operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { tableResultOrThrow } from "../../utils/snowError.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Update a record in a ServiceNow table partially (PATCH)
 *
 * @param table - The table name
 * @param sysId - The sys_id of the record to update
 * @param data - The data to update
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data
 */
export async function updateTableRecord(
	table: string,
	sysId: string,
	data: Record<string, any>,
	returnHeaders = false,
	instanceUrl?: string,
	params?: Record<string, string>
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/table/${table}/${sysId}`, baseUrl);
			Object.entries(params ?? {}).forEach(([key, value]) =>
				url.searchParams.set(key, value)
			);
			return requestJson(url.toString(), {
				method: "PATCH",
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
		logger.error("ServiceNow PATCH request failed", {
			table,
			sysId,
			data,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Update multiple records in a ServiceNow table partially (PATCH)
 *
 * @param table - The table name
 * @param updates - Array of objects with sysId and data properties
 * @param returnHeaders - Whether to return response headers
 * @returns Array of updated records
 */
export async function updateTableRecords(
	table: string,
	updates: Array<{ sysId: string; data: Record<string, any> }>,
	returnHeaders = false,
	instanceUrl?: string
) {
	if (!Array.isArray(updates) || updates.length === 0) {
		throw new Error("Updates must be a non-empty array");
	}

	const results = [];
	const allHeaders = new Map();

	// Process records in batches to avoid overwhelming the API
	const batchSize = 50;
	for (let i = 0; i < updates.length; i += batchSize) {
		const batch = updates.slice(i, i + batchSize);

		try {
			for (const update of batch) {
				const response = await updateTableRecord(
					table,
					update.sysId,
					update.data,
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
			logger.error("ServiceNow batch PATCH request failed", {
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
