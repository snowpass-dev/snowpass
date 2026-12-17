/**
 * Instance app-search service — the two-table (`v_plugin` + `sys_scope`)
 * search behind the `search_instance_apps` tool (issue #158).
 *
 * One service call issues ONE query per table against the same instance,
 * then tags every row with its source type. Matching uses ServiceNow's
 * `LIKE` encoded-query operator on `name`, which is case-insensitive
 * (ServiceNow has no `ILIKE` operator).
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { withAuthRetry } from "../../auth/index.js";

/** A single search hit, tagged with the table it came from. */
export interface InstanceAppSearchResult {
	/** Source table: "plugin" (v_plugin) or "app" (sys_scope). */
	type: "plugin" | "app";
	/** Plugin id (e.g. "com.snc.incident") or application scope (e.g. "x_snc_itil_app"). */
	id: string;
	/** Display name as written on the instance. */
	name: string;
	/** Version string, or null when the table/row carries no version. */
	version: string | null;
	/** Whether the plugin/app is active; null when the row omits it. */
	active: boolean | null;
}

/** Rows as the Table API returns them (all fields optional/loosely typed). */
interface RawRow {
	id?: unknown;
	scope?: unknown;
	name?: unknown;
	version?: unknown;
	active?: unknown;
}

function toVersion(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}

function toActive(value: unknown): boolean | null {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	return null;
}

/**
 * Run ONE `nameLIKE<query>` request against a table and map its rows
 * onto tagged results, skipping malformed rows.
 */
async function searchTable(
	instanceUrl: string,
	table: "v_plugin" | "sys_scope",
	type: "plugin" | "app",
	idField: "id" | "scope",
	query: string
): Promise<InstanceAppSearchResult[]> {
	const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
		const url = new URL(`/api/now/table/${table}`, baseUrl);
		// LIKE is ServiceNow's case-insensitive substring operator.
		url.searchParams.set("sysparm_query", `nameLIKE${query}`);
		url.searchParams.set("sysparm_fields", `${idField},name,version,active`);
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

	const rows = (
		(await response.body.json()) as {
			result?: Array<RawRow | null>;
		}
	).result;

	const results: InstanceAppSearchResult[] = [];
	for (const row of rows ?? []) {
		const id = row?.[idField];
		const name = row?.name;
		// A row without both an id and a name is unusable — skip it rather
		// than emit a partial result.
		if (typeof id !== "string" || id === "" || typeof name !== "string" || name === "") {
			continue;
		}
		results.push({
			type,
			id,
			name,
			version: toVersion(row?.version),
			active: toActive(row?.active)
		});
	}
	return results;
}

/**
 * Search BOTH `v_plugin` (plugins) and `sys_scope` (application scopes) on
 * the target instance for `query` — one call, two tagged result sets.
 *
 * @param instanceUrl - Origin URL of the target instance
 * @param query - Case-insensitive substring matched against each table's `name`
 * @returns Tagged results: plugins first, then apps; every entry carries
 *          type/id/name/version/active
 */
export async function searchInstanceApps(
	instanceUrl: string,
	query: string
): Promise<InstanceAppSearchResult[]> {
	const [plugins, apps] = await Promise.all([
		searchTable(instanceUrl, "v_plugin", "plugin", "id", query),
		searchTable(instanceUrl, "sys_scope", "app", "scope", query)
	]);
	return [...plugins, ...apps];
}
