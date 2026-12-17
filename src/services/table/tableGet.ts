/**
 * ServiceNow Table API - GET operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { describeServiceNowError } from "../../utils/snowError.js";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Get records from a ServiceNow table
 *
 * @param table - The table name
 * @param params - Optional query parameters
 * @param returnHeaders - Whether to return response headers
 * @param instanceUrl - Optional. Origin URL of the target instance; when set,
 *                     credentials come from the local browser-SSO credential store.
 * @returns The API response data and optionally headers
 */
export async function getTableRecords(
	table: string,
	params?: Record<string, string>,
	returnHeaders?: false,
	instanceUrl?: string
): Promise<any[]>;
export async function getTableRecords(
	table: string,
	params: Record<string, string> | undefined,
	returnHeaders: true,
	instanceUrl?: string
): Promise<{ result: any[]; headers: Record<string, string | string[] | undefined> }>;
export async function getTableRecords(
	table: string,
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
				method: "GET",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(await describeServiceNowError(response));
		}

		const data = (await response.body.json()) as any;

		if (returnHeaders) {
			return {
				result: data.result,
				headers: response.headers
			};
		} else {
			return data.result;
		}
	} catch (error) {
		logger.error("ServiceNow GET request failed", { table, error: getErrorMessage(error) });
		throw error;
	}
}

/**
 * Get a single record from a ServiceNow table by sys_id
 *
 * @param table - The table name
 * @param sysId - The sys_id of the record
 * @param params - Optional query parameters
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data and optionally headers
 */
export async function getTableRecord(
	table: string,
	sysId: string,
	params?: Record<string, string>,
	returnHeaders?: false,
	instanceUrl?: string
): Promise<any>;
export async function getTableRecord(
	table: string,
	sysId: string,
	params: Record<string, string> | undefined,
	returnHeaders: true,
	instanceUrl?: string
): Promise<{ result: any; headers: Record<string, string | string[] | undefined> }>;
export async function getTableRecord(
	table: string,
	sysId: string,
	params?: Record<string, string>,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/table/${table}/${sysId}`, baseUrl);
			if (params) {
				Object.entries(params).forEach(([key, value]) => {
					url.searchParams.append(key, value);
				});
			}
			return requestJson(url.toString(), {
				method: "GET",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(await describeServiceNowError(response));
		}

		const data = (await response.body.json()) as any;

		if (returnHeaders) {
			return {
				result: data.result,
				headers: response.headers
			};
		} else {
			return data.result;
		}
	} catch (error) {
		logger.error("ServiceNow GET record request failed", {
			table,
			sysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Get the number of records in a ServiceNow table
 */
export async function getTableRecordCount(
	table: string,
	params?: Record<string, string>,
	instanceUrl?: string
) {
	const countParams = { ...(params || {}), sysparm_count: "true", sysparm_limit: "1" };

	try {
		const response = await getTableRecords(table, countParams, true, instanceUrl);
		const raw = response.headers["x-total-count"];
		const countHeader = Array.isArray(raw) ? raw[0] : raw;
		return countHeader ? parseInt(countHeader, 10) : 0;
	} catch (error) {
		logger.error("ServiceNow GET count request failed", {
			table,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
