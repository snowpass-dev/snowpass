/**
 * ServiceNow App Creator API - Table operations
 * Unified tool for table creation, column addition, and ACL management
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";
import { getTableRecord } from "../table/tableGet.js";

/**
 * Action types for the App Creator API
 */
export type AppCreatorAction = "create_table" | "add_columns" | "add_acls" | "create_menu_modules";

/**
 * Auto number configuration for table creation
 */
export interface AutoNumberConfig {
	prefix: string;
	number?: number;
	digits?: number | string;
}

/**
 * Column choice option
 */
export interface ColumnChoice {
	label: string;
	value: string;
}

/**
 * Column definition for table creation or column addition
 */
export interface ColumnDefinition {
	name: string;
	label?: string;
	type: string;
	reference?: string;
	default_value?: string;
	display?: boolean;
	mandatory?: boolean;
	length?: number;
	choices?: ColumnChoice[];
}

/**
 * Parameters for table creation
 */
export interface CreateTableParams {
	name: string;
	label: string;
	is_extendable?: boolean;
	domain_separate?: boolean;
	extends?: string;
	auto_number?: AutoNumberConfig;
	columns?: ColumnDefinition[];
}

/**
 * Parameters for adding columns to a table
 */
export interface AddColumnsParams {
	columns: ColumnDefinition[];
}

/**
 * Permission configuration for ACLs
 */
export interface AclPermissions {
	read: boolean;
	write: boolean;
	delete: boolean;
	create: boolean;
}

/**
 * Access control configuration for a role
 */
export interface AccessControl {
	roleSysId: string;
	permissions: AclPermissions;
}

/**
 * Parameters for adding ACLs to a table
 */
export interface AddAclsParams {
	accessControls: AccessControl[];
}

/**
 * Parameters for the unified App Creator action
 */
export interface AppCreatorParams {
	action: AppCreatorAction;
	appScopeSysId: string;
	table?: string;
	create?: CreateTableParams;
	addColumns?: AddColumnsParams;
	addAcls?: AddAclsParams;
	createMenuModules?: boolean;
	menuModulesRoles?: string[];
	createMenuModulesParams?: CreateMenuModulesParams;
	waitForCompletion?: boolean;
	pollEveryMs?: number;
	timeoutMs?: number;
	instanceUrl?: string;
}

/**
 * Progress worker status response
 */
export interface ProgressWorkerResponse {
	result: {
		state: string;
		status?: string;
		percent_complete?: number;
		error?: string;
		[key: string]: any;
	};
}

/**
 * Utility: remove null/undefined recursively from plain objects/arrays
 */
function pruneNulls<T>(value: T): T {
	if (Array.isArray(value)) {
		const filtered = (value as unknown as any[]).filter((v) => v !== undefined && v !== null);
		const mapped = filtered.map((v: any) => pruneNulls(v));
		return mapped as unknown as T;
	}
	if (value && typeof value === "object") {
		const result: any = {};
		Object.entries(value as any).forEach(([k, v]) => {
			if (v !== undefined && v !== null) {
				result[k] = pruneNulls(v as any);
			}
		});
		return result as T;
	}
	return value;
}

/**
 * Utility: derive a human label from a tech name (e.g., my_field_name -> My Field Name)
 */
function deriveLabelFromName(name: string): string {
	const spaced = name.replace(/[_-]+/g, " ").trim();
	return spaced.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 80);
}

/**
 * Utility: clamp polling config to sane values
 */
function normalizePolling(pollEveryMs?: number, timeoutMs?: number) {
	const interval = Math.min(Math.max(pollEveryMs ?? 2000, 500), 10000); // 0.5s - 10s
	const timeout = Math.max(timeoutMs ?? 120000, 5000); // >= 5s
	return { interval, timeout };
}

/**
 * Resolve app scope: require explicit param from the request
 */
function resolveAppScope(appScopeSysId?: string): string {
	const scope = appScopeSysId?.trim();
	if (!scope) {
		throw new Error("Missing appScopeSysId. Provide it explicitly in the request.");
	}
	return scope;
}

/**
 * Sanitize and default create-table params
 */
function sanitizeCreateParams(input: CreateTableParams): CreateTableParams {
	const columns = (input.columns || []).map((col) => {
		const base = { ...col };
		if (!base.label) base.label = deriveLabelFromName(base.name);
		if (base.label && base.label.length > 80) base.label = base.label.slice(0, 80);
		return pruneNulls(base);
	});

	const out: CreateTableParams = pruneNulls({
		...input,
		is_extendable: input.is_extendable ?? false,
		domain_separate: input.domain_separate ?? false,
		columns: columns.length ? columns : undefined
	});

	// Validate name/label lengths as per docs (<= 80). Truncate label, error on name.
	if (out.name && out.name.length > 80) {
		throw new Error(`Table name exceeds 80 characters: ${out.name.length}`);
	}
	if (out.label && out.label.length > 80) {
		out.label = out.label.slice(0, 80);
	}
	return out;
}

/**
 * Sanitize add-columns params
 */
function sanitizeAddColumnsParams(input: AddColumnsParams): AddColumnsParams {
	if (!input.columns || !input.columns.length) {
		throw new Error("add_columns requires at least one column");
	}
	const columns = input.columns.map((col) => {
		const base = { ...col };
		if (!base.type || !base.name) {
			throw new Error("Each column must include name and type");
		}
		if (!base.label) base.label = deriveLabelFromName(base.name);
		if (base.label && base.label.length > 80) base.label = base.label.slice(0, 80);
		return pruneNulls(base);
	});
	return { columns };
}

/**
 * Sanitize ACLs (default to read-only if permissions missing)
 */
function sanitizeAddAclsParams(input: AddAclsParams): AddAclsParams {
	if (!input.accessControls || !input.accessControls.length) {
		throw new Error("add_acls requires at least one access control");
	}
	const accessControls = input.accessControls.map((ac) => {
		const perms = ac.permissions ?? { read: true, write: false, delete: false, create: false };
		const normalized = {
			read: perms.read ?? false,
			write: perms.write ?? false,
			delete: perms.delete ?? false,
			create: perms.create ?? false
		};
		return pruneNulls({ roleSysId: ac.roleSysId, permissions: normalized });
	});
	return { accessControls };
}

/**
 * Performs an App Creator action (create table, add columns, or add ACLs)
 *
 * @param params - Parameters for the App Creator action
 * @returns The API response data
 */
export async function performAppCreatorAction(params: AppCreatorParams) {
	const {
		action,
		appScopeSysId,
		waitForCompletion = false,
		pollEveryMs = 2000,
		timeoutMs = 120000,
		createMenuModules = true, // Default to true for automatic menu module creation
		menuModulesRoles = [],
		instanceUrl
	} = params;

	try {
		let response;
		let createdTableName: string | undefined;
		const scope = resolveAppScope(appScopeSysId);
		const { interval, timeout } = normalizePolling(pollEveryMs, timeoutMs);

		switch (action) {
			case "create_table":
				if (!params.create) {
					throw new Error("create parameter is required for create_table action");
				}
				const sanitizedCreateParams = sanitizeCreateParams(params.create);
				response = await createTable(scope, sanitizedCreateParams, instanceUrl);
				createdTableName = sanitizedCreateParams.name;
				break;

			case "add_columns":
				if (!params.table) {
					throw new Error("table parameter is required for add_columns action");
				}
				if (!params.addColumns) {
					throw new Error("addColumns parameter is required for add_columns action");
				}
				response = await addColumnsToTable(
					scope,
					params.table,
					sanitizeAddColumnsParams(params.addColumns),
					instanceUrl
				);
				break;

			case "add_acls":
				if (!params.table) {
					throw new Error("table parameter is required for add_acls action");
				}
				if (!params.addAcls) {
					throw new Error("addAcls parameter is required for add_acls action");
				}
				response = await addAclsToTable(
					scope,
					params.table,
					sanitizeAddAclsParams(params.addAcls),
					instanceUrl
				);
				// ACLs don't return a progress worker, so we return immediately
				return response;

			case "create_menu_modules":
				if (!params.createMenuModulesParams) {
					throw new Error(
						"createMenuModulesParams is required for create_menu_modules action"
					);
				}
				response = await createMenuModulesForTables(
					params.createMenuModulesParams,
					scope,
					instanceUrl
				);
				// Menu modules don't return a progress worker, so we return immediately
				return response;

			default:
				throw new Error(`Unsupported action: ${action}`);
		}

		// For create_table and add_columns, we can poll the progress worker if requested
		let finalResponse = response;
		if (waitForCompletion && (action === "create_table" || action === "add_columns")) {
			const progressWorkerId = response.result;
			finalResponse = await pollProgressWorker(
				progressWorkerId,
				interval,
				timeout,
				instanceUrl
			);
		}

		// Create menu modules automatically after table creation if requested
		if (action === "create_table" && createMenuModules && createdTableName) {
			try {
				// Get the app name from the scope record
				const scopeRecord: any = await getTableRecord(
					"sys_scope",
					scope,
					{ sysparm_fields: "name" },
					false,
					instanceUrl
				).catch(() => null);
				const appName = scopeRecord?.name || "Application";

				// Create menu modules for the newly created table
				const menuResponse = await createMenuModulesForTables(
					{
						name: appName,
						tables: [createdTableName],
						roles: menuModulesRoles
					},
					scope,
					instanceUrl
				);

				// Add menu module creation result to the response
				finalResponse = {
					...finalResponse,
					menuModules: menuResponse
				};

				logger.info("Created menu modules for table", { table: createdTableName, appName });
			} catch (menuError) {
				// Log the error but don't fail the entire operation
				logger.error("Failed to create menu modules", {
					table: createdTableName,
					error: getErrorMessage(menuError)
				});

				// Add error info to the response
				finalResponse = {
					...finalResponse,
					menuModulesError: getErrorMessage(menuError)
				};
			}
		}

		return finalResponse;
	} catch (error) {
		logger.error("ServiceNow App Creator API request failed", {
			action: params.action,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Creates a new table in ServiceNow
 *
 * @param appScopeSysId - The sys_id of the application scope
 * @param params - Parameters for table creation
 * @returns The API response data
 */
async function createTable(appScopeSysId: string, params: CreateTableParams, instanceUrl?: string) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/appcreator/tables`, baseUrl);
			url.searchParams.append("sysparm_transaction_scope", appScopeSysId);
			return request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(params)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		return (await response.body.json()) as any;
	} catch (error) {
		logger.error("ServiceNow create table request failed", { error: getErrorMessage(error) });
		throw error;
	}
}

/**
 * Adds columns to an existing table in ServiceNow
 *
 * @param appScopeSysId - The sys_id of the application scope
 * @param table - The name of the table to add columns to
 * @param params - Parameters for adding columns
 * @returns The API response data
 */
async function addColumnsToTable(
	appScopeSysId: string,
	table: string,
	params: AddColumnsParams,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/appcreator/tables/${table}/columns`, baseUrl);
			url.searchParams.append("sysparm_transaction_scope", appScopeSysId);
			return request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(params)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		return (await response.body.json()) as any;
	} catch (error) {
		logger.error("ServiceNow add columns request failed", {
			table,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Adds ACLs to an existing table in ServiceNow
 *
 * @param appScopeSysId - The sys_id of the application scope
 * @param table - The name of the table to add ACLs to
 * @param params - Parameters for adding ACLs
 * @returns The API response data
 */
async function addAclsToTable(
	appScopeSysId: string,
	table: string,
	params: AddAclsParams,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/appcreator/tables/${table}/acls`, baseUrl);
			url.searchParams.append("sysparm_transaction_scope", appScopeSysId);
			return request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(params)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		return (await response.body.json()) as any;
	} catch (error) {
		logger.error("ServiceNow add ACLs request failed", {
			table,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Interface for menu module creation parameters
 */
export interface CreateMenuModulesParams {
	name: string;
	tables: string[];
	roles?: string[];
}

/**
 * Creates menu modules for tables in ServiceNow
 *
 * @param params - Parameters for creating menu modules
 * @param appScopeSysId - The sys_id of the application scope
 * @returns The API response data
 */
export async function createMenuModulesForTables(
	params: CreateMenuModulesParams,
	appScopeSysId?: string,
	instanceUrl?: string
) {
	try {
		// Prepare request body - roles can be null, empty array, or missing
		const requestBody = pruneNulls({
			name: params.name,
			tables: params.tables,
			roles: params.roles
		});

		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/appcreator/userinterface/classic`, baseUrl);
			if (appScopeSysId) {
				url.searchParams.append("sysparm_transaction_scope", appScopeSysId);
			}
			return request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(requestBody)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		return (await response.body.json()) as any;
	} catch (error) {
		logger.error("ServiceNow create menu modules request failed", {
			name: params.name,
			tables: params.tables,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Polls a progress worker until completion or timeout
 *
 * @param progressWorkerId - The sys_id of the progress worker
 * @param pollEveryMs - Polling interval in milliseconds
 * @param timeoutMs - Timeout in milliseconds
 * @returns The final progress worker record
 */
async function pollProgressWorker(
	progressWorkerId: string,
	pollEveryMs: number,
	timeoutMs: number,
	instanceUrl?: string
) {
	const startTime = Date.now();
	let lastResponse: any = null;

	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	while (Date.now() - startTime < timeoutMs) {
		try {
			const response = await getTableRecord(
				"sys_progress_worker",
				progressWorkerId,
				undefined,
				false,
				instanceUrl
			);
			lastResponse = response;

			// Check if the worker has completed or failed
			if (
				response.state === "complete" ||
				response.state === "error" ||
				response.state === "cancelled" ||
				response.state === "failed"
			) {
				return {
					result: response
				};
			}

			// Wait before polling again
			await sleep(pollEveryMs);
		} catch (error) {
			logger.error("Error polling progress worker", {
				progressWorkerId,
				error: getErrorMessage(error)
			});
			throw error;
		}
	}

	// If we reach here, we've timed out
	throw new Error(
		`Timeout waiting for progress worker ${progressWorkerId} to complete. Last state: ${JSON.stringify(lastResponse)}`
	);
}
