import { requestJson } from "../../utils/jsonRequest.js";
import { withAuthRetry } from "../../auth/index.js";
import {
	getMgmtFieldsCsv,
	parseManagementChain,
	stripMgmtLevelFields
} from "../../utils/managementChain.js";

const DEFAULT_ENRICHMENT_FIELDS =
	"name,user_name,email,employee_number,mobile_phone,location,city,time_zone,country,department,company,manager,u_type,title";

/**
 * Get the currently authenticated user from any ServiceNow instance.
 *
 * Uses the standard `/api/now/ui/user/current_user` endpoint and enriches the
 * result with `sys_user` fields — display values on, matching the other user-context
 * get_me variants, minus the hardcoded instance.
 *
 * @param includeManagementChain - Append u_mgmt_level* fields and parse them
 *                                 into `management_chain` (default true)
 * @param instanceUrl - Optional. Origin URL of the target instance; when set,
 *                      credentials come from the local browser-SSO credential store.
 * @returns Enriched current-user record
 */
export async function getCurrentUser(
	includeManagementChain: boolean = true,
	instanceUrl?: string
): Promise<Record<string, any>> {
	// Basic current-user info from the standard identity endpoint
	const currentResponse = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
		const url = new URL("/api/now/ui/user/current_user", baseUrl);
		return requestJson(url.toString(), {
			method: "GET",
			headers: {
				Accept: "application/json",
				...authHeaders
			}
		});
	});

	if (currentResponse.statusCode >= 400) {
		throw new Error(`ServiceNow API error: ${currentResponse.statusCode}`);
	}

	const currentData = ((await currentResponse.body.json()) as { result?: any }).result;

	if (!currentData || !currentData.user_sys_id) {
		throw new Error("Failed to retrieve current user information");
	}

	// Build the fields list for sys_user enrichment
	let fields = DEFAULT_ENRICHMENT_FIELDS;
	if (includeManagementChain) {
		fields += `,${getMgmtFieldsCsv()}`;
	}

	const detailsResponse = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
		const url = new URL("/api/now/table/sys_user", baseUrl);
		url.searchParams.set("sysparm_query", `sys_id=${currentData.user_sys_id}`);
		url.searchParams.set("sysparm_fields", fields);
		url.searchParams.set("sysparm_display_value", "true");
		url.searchParams.set("sysparm_limit", "1");
		return requestJson(url.toString(), {
			method: "GET",
			headers: {
				Accept: "application/json",
				...authHeaders
			}
		});
	});

	if (detailsResponse.statusCode >= 400) {
		throw new Error(`ServiceNow API error: ${detailsResponse.statusCode}`);
	}

	const userDetails = ((await detailsResponse.body.json()) as { result?: any[] }).result;

	// Merge the responses
	if (userDetails && userDetails.length > 0) {
		let enriched = { ...currentData, ...userDetails[0] };

		if (includeManagementChain) {
			const chain = parseManagementChain(enriched);
			enriched = { ...stripMgmtLevelFields(enriched), ...chain };
		}

		return enriched;
	}

	return currentData;
}

/**
 * Search for users in the `sys_user` table on any ServiceNow instance.
 *
 * Display values default to true so identity fields return names rather than
 * raw sys_ids; an explicit `sysparm_display_value` param takes precedence.
 *
 * @param params - Query parameters for the sys_user table
 * @param instanceUrl - Optional. Origin URL of the target instance
 * @returns Array of user records
 */
export async function getUsers(
	params?: Record<string, string>,
	instanceUrl?: string
): Promise<any[]> {
	const effectiveParams: Record<string, string> = {
		sysparm_display_value: "true",
		...(params ?? {})
	};

	const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
		const url = new URL("/api/now/table/sys_user", baseUrl);
		Object.entries(effectiveParams).forEach(([key, value]) => {
			url.searchParams.set(key, value);
		});
		return requestJson(url.toString(), {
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

	const data = (await response.body.json()) as { result?: any[] };
	return data.result ?? [];
}
