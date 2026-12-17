/**
 * Column Operations for App Creator
 * Handles column addition operations
 */
import { logger } from "../../../../utils/index.js";
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import { ColumnAddParams, AppCreatorActionParams } from "../types.js";

/**
 * Handle column addition operation
 */
export async function handleColumnAddition(params: AppCreatorActionParams): Promise<any> {
	if (!params.table) {
		throw new Error("Table name is required for column addition operation");
	}

	logger.info("Handling column addition operation", {
		appScopeSysId: params.appScopeSysId,
		table: params.table,
		columnCount: params.addColumns?.columns?.length || 0
	});

	return performAppCreatorAction({
		action: "add_columns",
		appScopeSysId: params.appScopeSysId,
		table: params.table,
		addColumns: params.addColumns,
		waitForCompletion: params.waitForCompletion,
		pollEveryMs: params.pollEveryMs,
		timeoutMs: params.timeoutMs,
		instanceUrl: params.instanceUrl
	});
}
