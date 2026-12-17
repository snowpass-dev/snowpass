/**
 * Table Operations for App Creator
 * Handles table creation and related operations
 */
import { logger } from "../../../../utils/index.js";
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import { TableCreateParams, AppCreatorActionParams } from "../types.js";
import { normalizeTableName } from "../resolvers.js";

/**
 * Prepare table creation parameters with normalized table name
 */
export function prepareTableCreation(
	create: TableCreateParams,
	scopeStr?: string
): TableCreateParams {
	const result = { ...create };

	// Normalize table name with scope prefix if needed
	if (scopeStr && result.name) {
		result.name = normalizeTableName(result.name, scopeStr);
	}

	return result;
}

/**
 * Handle table creation operation
 */
export async function handleTableCreation(params: AppCreatorActionParams): Promise<any> {
	logger.info("Handling table creation operation", {
		appScopeSysId: params.appScopeSysId,
		tableName: params.create?.name
	});

	return performAppCreatorAction({
		action: "create_table",
		appScopeSysId: params.appScopeSysId,
		create: params.create,
		waitForCompletion: params.waitForCompletion,
		pollEveryMs: params.pollEveryMs,
		timeoutMs: params.timeoutMs,
		createMenuModules: params.createMenuModules,
		menuModulesRoles: params.menuModulesRoles,
		instanceUrl: params.instanceUrl
	});
}

/**
 * Handle menu module creation operation
 */
export async function handleMenuModuleCreation(params: AppCreatorActionParams): Promise<any> {
	logger.info("Handling menu module creation operation", {
		appScopeSysId: params.appScopeSysId,
		moduleParams: params.createMenuModulesParams
	});

	return performAppCreatorAction({
		action: "create_menu_modules",
		appScopeSysId: params.appScopeSysId,
		createMenuModulesParams: params.createMenuModulesParams,
		waitForCompletion: params.waitForCompletion,
		pollEveryMs: params.pollEveryMs,
		timeoutMs: params.timeoutMs,
		instanceUrl: params.instanceUrl
	});
}
