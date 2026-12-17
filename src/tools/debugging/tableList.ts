/**
 * Shared table-list guard for the debugging toolset.
 *
 * Every debugging tool reads one ServiceNow log table through `getTableRecords`
 * and turns a failure into the same tool error. The only per-table nuance is
 * HTTP 403 (ACL / missing role), which is remapped to a table-specific
 * access-denied message; everything else is passed through as-is. Keeping this
 * in one place avoids five copies of the same mapping.
 */
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";

const FORBIDDEN = /ServiceNow API error: 403\b/;

/**
 * Build the tool-error response for a failed `getTableRecords` call.
 *
 * A 403 becomes `Access to <table> was denied (403) — the authenticated user
 * may lack the required role.`; any other error keeps its `getErrorMessage`
 * text. Never surfaces response bodies, headers or query strings.
 */
export function tableListErrorResponse(table: string, error: unknown) {
	const message = getErrorMessage(error);
	if (FORBIDDEN.test(message)) {
		return createToolResponse(
			null,
			`Access to ${table} was denied (403) — the authenticated user may lack the required role.`
		);
	}
	return createToolResponse(null, message);
}
