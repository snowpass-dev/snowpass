/**
 * Handler for App Creator Table Operations
 * Orchestrates the workflow for different operations
 */
import { logger } from "../../../utils/index.js";
import { createToolResponse, handleServiceNowError } from "@utils/toolHelpers.js";
import {
	AppCreatorActionParams,
	AppCreatorTableOperationsParams,
	AclAddParams,
	ResolvedAclParams,
	AccessControlDefinition,
	ColumnAddParams,
	TableCreateParams,
	MenuModuleParams,
	ToolResponse
} from "./types.js";
import { resolveAppScopeSysId, fetchScopeRecord, normalizeTableName } from "./resolvers.js";
import { validateInputParameters } from "./validators.js";
import { handleTableCreation, handleMenuModuleCreation } from "./operations/tableOperations.js";
import { handleColumnAddition } from "./operations/columnOperations.js";
import { handleAclAddition, resolveAclRoles } from "./operations/aclOperations.js";

/**
 * Main handler function for app creator table operations
 */
export async function handleAppCreatorTableOperations(params: AppCreatorTableOperationsParams) {
	const {
		action,
		appScopeSysId,
		appName,
		appScope,
		table,
		create,
		addColumns,
		addAcls,
		createMenuModulesParams,
		waitForCompletion = false,
		pollEveryMs = 2000,
		timeoutMs = 120000,
		createMenuModules,
		menuModulesRoles,
		instanceUrl
	} = params;

	// Validate input parameters based on action
	const validationError = validateInputParameters(params);
	if (validationError) {
		return createToolResponse(null, validationError);
	}

	logger.info("Performing App Creator table operation", {
		action,
		appScopeSysId,
		appName,
		appScope,
		table,
		waitForCompletion
	});

	try {
		// Resolve application scope sys_id from provided identifiers
		const resolvedScopeSysId = await resolveAppScopeSysId(
			appScopeSysId,
			appName,
			appScope,
			instanceUrl
		);

		// Fetch scope string for prefixing names when needed
		const { scopeStr } = await fetchScopeRecord(resolvedScopeSysId, instanceUrl);

		// Normalize table name with scope prefix if needed
		let tableResolved = table;
		if (scopeStr && tableResolved) {
			tableResolved = normalizeTableName(tableResolved, scopeStr);
		}

		// Prepare create parameters with normalized table name if needed
		let createResolved = create;
		if (action === "create_table" && createResolved && scopeStr) {
			createResolved = { ...createResolved };
			createResolved.name = normalizeTableName(createResolved.name, scopeStr);
		}

		// Resolve ACL roles if needed
		let addAclsResolved = addAcls;
		if (action === "add_acls" && addAclsResolved) {
			addAclsResolved = await resolveAclRoles(addAclsResolved, scopeStr, instanceUrl);
		}

		// Common parameters for all operations
		const commonParams: AppCreatorActionParams = {
			action,
			appScopeSysId: resolvedScopeSysId,
			table: tableResolved,
			create: createResolved,
			addColumns,
			addAcls: addAclsResolved as ResolvedAclParams,
			createMenuModulesParams,
			waitForCompletion,
			pollEveryMs,
			timeoutMs,
			createMenuModules,
			menuModulesRoles,
			instanceUrl
		};

		// Delegate to the appropriate operation handler based on action
		let result;
		switch (action) {
			case "create_table":
				result = await handleTableCreation(commonParams);
				break;
			case "add_columns":
				result = await handleColumnAddition(commonParams);
				break;
			case "add_acls":
				result = await handleAclAddition(commonParams);
				break;
			case "create_menu_modules":
				result = await handleMenuModuleCreation(commonParams);
				break;
			default:
				return createToolResponse(null, `Unsupported action: ${action}`);
		}

		return createToolResponse({
			success: true,
			result
		});
	} catch (error) {
		logger.error("App Creator table operation failed", {
			action,
			appScopeSysId,
			appName,
			appScope,
			table,
			error
		});
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}
