/**
 * ServiceNow UI Table Metadata API – GET operation
 * Retrieve metadata for all columns of a table
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Get improved metadata records from a ServiceNow table
 *
 * @param table - The table name
 * @param instanceUrl - Optional. Origin URL of the target instance.
 * @returns The API response data containing metadata for the table
 */
export async function getTableMetadata(tableName: string, instanceUrl?: string) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/ui/meta/${tableName}`, baseUrl);
			return requestJson(url.toString(), {
				method: "GET",
				headers: {
					...authHeaders,
					Accept: "application/json"
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`Failed to fetch table metadata: ${response.statusCode}`);
		}

		const data = (await response.body.json()) as any;
		return data;
	} catch (error) {
		logger.error("ServiceNow GET metadata request failed", {
			tableName,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
