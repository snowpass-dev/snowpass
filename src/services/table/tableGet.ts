/**
 * ServiceNow Table API - GET operations
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { describeServiceNowError, tableResultOrThrow } from "../../utils/snowError.js";

/**
 * Longest request URL sent. Measured on a live instance: about 7.8 KB
 * succeeds and 8.5 KB is refused with an HTML 414.
 */
export const MAX_REQUEST_URL_BYTES = 8000;

export class QueryTooLongError extends Error {
	readonly code = "query_too_long";
	constructor(bytes: number) {
		super(
			`query_too_long: the request URL would be ${bytes} bytes; ServiceNow refuses URLs over about 8 KB (HTTP 414). ` +
				`Split the query into several calls (for sys_idIN lists, about 200 sys_ids per call) or request fewer fields.`
		);
		this.name = "QueryTooLongError";
	}
}

function checkUrlLength(url: URL): void {
	const bytes = Buffer.byteLength(url.toString(), "utf8");
	if (bytes > MAX_REQUEST_URL_BYTES) throw new QueryTooLongError(bytes);
}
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
			// Snowpass pages with offset/limit itself. Building the Link header
			// fails with a 400 on long queries (measured at ~6.5 KB), so ask the
			// instance not to.
			if (!url.searchParams.has("sysparm_suppress_pagination_header")) {
				url.searchParams.set("sysparm_suppress_pagination_header", "true");
			}
			checkUrlLength(url);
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

		const result = tableResultOrThrow(await response.body.json(), response.statusCode);

		if (returnHeaders) {
			return {
				result,
				headers: response.headers
			};
		} else {
			return result;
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
			checkUrlLength(url);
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

		const result = tableResultOrThrow(await response.body.json(), response.statusCode);

		if (returnHeaders) {
			return {
				result,
				headers: response.headers
			};
		} else {
			return result;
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
	// The Table API reports the match count in X-Total-Count; it has no
	// sysparm_count parameter (that belongs to the Aggregate API).
	const countParams = { ...(params || {}), sysparm_limit: "1", sysparm_fields: "sys_id" };

	try {
		const response = await getTableRecords(table, countParams, true, instanceUrl);
		const raw = response.headers["x-total-count"];
		const countHeader = Array.isArray(raw) ? raw[0] : raw;
		const count = countHeader !== undefined ? parseInt(countHeader, 10) : NaN;
		if (!Number.isFinite(count)) {
			// A missing header (stripped by a proxy, or a non-Table endpoint) is
			// not a count of zero.
			throw new Error(
				`count_unavailable: the instance did not return X-Total-Count for ${table}, so the record count is unknown.`
			);
		}
		return count;
	} catch (error) {
		logger.error("ServiceNow GET count request failed", {
			table,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
