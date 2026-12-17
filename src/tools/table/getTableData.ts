/**
 * Get Table Data Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords, getTableRecordCount } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { buildListParams, buildListResponse } from "@utils/pagination.js";
import { validateQuery, parseConditions } from "@utils/queryLint.js";
import { findUnknownQueryFields } from "@utils/tableSchema.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting table data
 */
export const tableDataTool: Tool = {
	name: "get_table_data",
	description:
		"Get records from any table on any ServiceNow instance, with deterministic pagination and ordering: " +
		"`offset`/`limit` (default 20, max 100) plus `order_by` + `order_dir`, and response `meta` " +
		"(`returned`, `offset`, `limit`, `hasMore`, `nextOffset`) telling you how to fetch the next page. " +
		"**USE THIS TOOL whenever the user mentions a specific instance by name** (e.g., 'acme', 'dev123456', 'mycompany-dev', any subdomain of service-now.com) — pass `instanceUrl=https://<instance>.service-now.com`. Works with ANY table, including: incident, change_request, problem, sn_customerservice_case, sys_user, kb_knowledge, sc_request, etc. " +
		"If `instanceUrl` is omitted, falls back to the default instance configured at startup. " +
		"Before sending, the query is checked: field names are matched against the table schema and common encoded-query mistakes are caught, because ServiceNow silently ignores a bad condition and returns unfiltered rows. " +
		"A query that fails those checks is not run; the response explains the fix. Responses carry `meta.total` (rows matching on the instance) and `warnings` when the result looks wrong, e.g. a filter that matched every row or fewer rows than the instance counted (often ACLs hiding records).",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table"
			},
			limit: {
				type: "number",
				description:
					"Maximum number of records to return (default: 20; values above 100 are clamped to 100 and reported in meta.notes)",
				default: 20
			},
			offset: {
				type: "number",
				description: "Number of records to skip for pagination (default: 0)",
				default: 0
			},
			order_by: {
				type: "string",
				description: "Field to order results by, e.g. 'sys_updated_on' (optional)"
			},
			order_dir: {
				type: "string",
				description: "Order direction for order_by (default: 'asc')",
				enum: ["asc", "desc"],
				default: "asc"
			},
			query: {
				type: "string",
				description: "ServiceNow query string to filter records (optional)"
			},
			fields: {
				type: "string",
				description:
					"Comma-separated list of fields to return (optional; use it to shrink oversized responses)"
			},
			skip_query_checks: {
				type: "boolean",
				description:
					"Run the query even if the pre-flight checks fail. Only use this when you are sure a flagged field or operator is valid."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/** Unfiltered row counts, cached briefly: one extra request per table, not per query. */
const totalCache = new Map<string, { at: number; total: number }>();
const TOTAL_TTL_MS = 60 * 1000;

async function unfilteredTotal(table: string, instanceUrl?: string): Promise<number> {
	const key = `${instanceUrl ?? ""}|${table}`;
	const hit = totalCache.get(key);
	if (hit && Date.now() - hit.at < TOTAL_TTL_MS) return hit.total;
	const total = await getTableRecordCount(table, {}, instanceUrl);
	totalCache.set(key, { at: Date.now(), total });
	return total;
}

/** Test hook. */
export function clearTotalCache(): void {
	totalCache.clear();
}

function textResult(payload: unknown, isError = false) {
	return {
		content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		...(isError ? { isError: true } : {})
	};
}

/**
 * Handle the get_table_data tool
 */
export async function handleGetTableData(args: {
	table: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	query?: string;
	fields?: string;
	skip_query_checks?: boolean;
	instanceUrl?: string;
}) {
	const { table, instanceUrl, skip_query_checks, ...listArgs } = args;
	logger.info("Getting table data", { table, ...listArgs, instanceUrl });

	const query = typeof listArgs.query === "string" ? listArgs.query.trim() : "";
	const warnings: string[] = [];

	if (query) {
		const lint = validateQuery(query);
		const unknownFields = await findUnknownQueryFields(table, query, instanceUrl);
		const errors = lint.issues.filter((issue) => issue.severity !== "warning");

		if (!skip_query_checks && (errors.length > 0 || unknownFields.length > 0)) {
			return textResult(
				{
					error: "query_check_failed",
					message:
						"The query was not run. ServiceNow would silently ignore the problems below and return the wrong rows (often every row in the table).",
					unknownFields: unknownFields.map(
						(u) => `${u.field}: "${u.segment}" is not a field on ${u.table}`
					),
					issues: errors,
					suggestions: lint.suggestions,
					next: "Fix the query (get_table_fields lists valid names) or pass skip_query_checks=true if you are certain it is right."
				},
				true
			);
		}
		for (const issue of lint.issues) {
			if (issue.severity === "warning") warnings.push(issue.message);
		}
	}

	const { params, page } = buildListParams(listArgs);
	const raw = await getTableRecords(table, params, true, instanceUrl);
	const result = Array.isArray(raw) ? raw : raw?.result;
	const headers: Record<string, string | string[] | undefined> =
		(!Array.isArray(raw) && raw?.headers) || {};
	const response = buildListResponse(result, page);

	const rawTotal = headers["x-total-count"];
	const totalHeader = Array.isArray(rawTotal) ? rawTotal[0] : rawTotal;
	const total = totalHeader !== undefined ? parseInt(totalHeader, 10) : NaN;
	const meta: Record<string, unknown> = { ...response.meta };

	if (Number.isFinite(total)) {
		meta.total = total;
		const returned = Array.isArray(result) ? result.length : 0;

		// The instance counted more matches than it returned on a short page:
		// row-level ACLs (or before-query rules) removed rows after the limit
		// was applied.
		if (returned < page.limit && page.offset + returned < total) {
			warnings.push(
				`The instance counts ${total} matching rows but returned ${returned} of the ${Math.min(page.limit, total - page.offset)} expected on this page. Rows are probably hidden by ACLs or a before-query rule for this user; the visible rows are not the full result.`
			);
		}

		// A filter that matched every row in the table is the signature of a
		// condition the platform ignored.
		if (query && parseConditions(query).length > 0 && total > 0) {
			try {
				if ((await unfilteredTotal(table, instanceUrl)) === total) {
					warnings.push(
						`The filter matched all ${total} rows in ${table}. If you expected fewer, ServiceNow may have ignored a condition (bad operator, bad dot-walk, or a value it could not parse). Do not use these rows for updates or deletes until you have confirmed the filter.`
					);
				}
			} catch (error) {
				logger.debug("Unfiltered count failed; skipping match-all check", { table });
			}
		}
	}

	return textResult({
		records: response.records,
		meta,
		...(warnings.length > 0 ? { warnings } : {})
	});
}

export const getTableDataEntry = defineTool({
	definition: tableDataTool,
	handle: handleGetTableData,
	telemetry: { kind: "table", arg: "table" }
});
