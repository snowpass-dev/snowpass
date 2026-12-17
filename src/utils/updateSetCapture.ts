/**
 * Where a metadata write was captured.
 *
 * A REST write to an application file (any table with sys_update_name) lands
 * in the session's current update set for the session's current scope, not
 * one chosen per call. In browser-SSO mode that is the human's own UI
 * session, so switching update set or scope in the browser moves where agent
 * writes land. Measured on a live instance: a write with no scope parameter
 * landed in "Default" (Global). Reporting the capture after each write lets
 * the agent notice before the change is lost in the wrong set.
 */
import { getTableRecords } from "../services/table/tableGet.js";
import type { ColumnMap } from "./tableSchema.js";
import { logger, getErrorMessage } from "./index.js";

export interface UpdateSetCapture {
	updateSet: string;
	updateSetState: string;
	application: string;
	scope: string;
	warning?: string;
}

/**
 * Look up the sys_update_xml entry for a saved metadata record. Returns null
 * for tables that are not application files, or when the lookup fails.
 */
export async function findUpdateSetCapture(args: {
	saved: Record<string, unknown> | null | undefined;
	columns: ColumnMap | null;
	expectedScope?: { sysId: string; scope?: string } | null;
	instanceUrl?: string;
}): Promise<UpdateSetCapture | null> {
	const { saved, columns, expectedScope, instanceUrl } = args;
	const updateName =
		saved && typeof saved.sys_update_name === "string" ? saved.sys_update_name : "";
	if (!updateName || (columns && !columns.has("sys_update_name"))) return null;
	try {
		const rows = await getTableRecords(
			"sys_update_xml",
			{
				sysparm_query: `name=${updateName}^ORDERBYDESCsys_updated_on`,
				sysparm_fields:
					"update_set.name,update_set.state,application.name,application.scope,application",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
		const row = Array.isArray(rows) ? rows[0] : undefined;
		if (!row) {
			return {
				updateSet: "",
				updateSetState: "",
				application: "",
				scope: "",
				warning:
					"No update set captured this change, so it will not move to other instances with an update set. Check that update-set tracking applies to this table."
			};
		}
		const capture: UpdateSetCapture = {
			updateSet: String(row["update_set.name"] ?? ""),
			updateSetState: String(row["update_set.state"] ?? ""),
			application: String(row["application.name"] ?? ""),
			scope: String(row["application.scope"] ?? "")
		};
		const appId =
			typeof row.application === "object" && row.application
				? String((row.application as { value?: unknown }).value ?? "")
				: String(row.application ?? "");
		const warnings: string[] = [];
		if (capture.updateSet.toLowerCase() === "default") {
			warnings.push(
				`The change landed in the "Default" update set of ${capture.application || "the current app"}. If it should ship with your work, switch to the right update set (switch_update_set) and repeat or move the change.`
			);
		}
		if (capture.updateSetState && capture.updateSetState !== "in progress") {
			warnings.push(
				`The update set "${capture.updateSet}" is ${capture.updateSetState}, not in progress.`
			);
		}
		if (expectedScope && appId && appId !== expectedScope.sysId) {
			warnings.push(
				`It was captured in ${capture.application} (${capture.scope}), not the requested scope ${expectedScope.scope ?? expectedScope.sysId}.`
			);
		}
		if (warnings.length) capture.warning = warnings.join(" ");
		return capture;
	} catch (error) {
		logger.debug("Update-set capture lookup failed", { error: getErrorMessage(error) });
		return null;
	}
}
