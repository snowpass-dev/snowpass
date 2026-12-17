/**
 * Application-scope resolution for the generic tools (`create_table`,
 * `create_table_record`, `create_script_include`).
 *
 * Kept apart from toolHelpers.ts because it calls the generic, instance-lane
 * table service: keeping it separate leaves the pure response helpers there
 * free of credential-store imports
 * (ADR-0003, enforced by src/auth/credentialLaneSeparation.test.ts).
 */
import { getTableRecords } from "@services/index.js";
import { logger } from "@utils/logger.js";

/**
 * Resolved scope information
 */
export interface ResolvedScope {
	sysId: string;
	scopeString?: string;
	name?: string;
}

/**
 * Helper function to resolve scope information to sys_id, scope string, and name.
 *
 * @param scopeInfo - Can be one of the following:
 * - sys_id: Direct system ID of the scope
 * - scope: Technical ID of the scope (e.g., sn_ex_sp)
 * - name: Display name of the application scope (e.g., Employee Center)
 * @returns Resolved scope with sys_id, scope string, and name — or undefined if not found
 */
export async function resolveScope(
	scopeInfo?: string,
	instanceUrl?: string
): Promise<ResolvedScope | undefined> {
	// If no scope info provided, return undefined
	if (!scopeInfo) {
		return undefined;
	}

	// Check if it's already a sys_id (32 characters, alphanumeric)
	if (/^[0-9a-f]{32}$/i.test(scopeInfo)) {
		logger.debug("Scope info appears to be a sys_id, fetching full record", { scopeInfo });

		try {
			const response = await getTableRecords(
				"sys_scope",
				{
					sysparm_query: `sys_id=${scopeInfo}`,
					sysparm_fields: "sys_id,scope,name",
					sysparm_limit: "1"
				},
				false,
				instanceUrl
			);

			if (Array.isArray(response) && response.length > 0) {
				return {
					sysId: response[0].sys_id,
					scopeString: response[0].scope,
					name: response[0].name
				};
			}
		} catch (error) {
			logger.warn("Could not fetch scope record for sys_id, using sys_id only", {
				scopeInfo,
				error
			});
		}

		return { sysId: scopeInfo };
	}

	try {
		let query = "";

		// If scopeInfo looks like a technical scope identifier (lowercase alphanumerics, underscores or dashes, up to 18 characters)
		if (/^[a-z0-9_-]{1,18}$/i.test(scopeInfo)) {
			query = `scope=${scopeInfo}`;
			logger.debug("Scope info appears to be a technical scope ID, querying sys_scope", {
				scope: scopeInfo
			});
		} else {
			// Assume it's a name
			query = `name=${scopeInfo}`;
			logger.debug("Scope info appears to be an application name, querying sys_scope", {
				name: scopeInfo
			});
		}

		const response = await getTableRecords(
			"sys_scope",
			{
				sysparm_query: query,
				sysparm_fields: "sys_id,scope,name",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);

		if (Array.isArray(response) && response.length > 0) {
			logger.debug("Scope resolved successfully", {
				scopeInfo,
				resolvedSysId: response[0].sys_id,
				resolvedName: response[0].name,
				resolvedScope: response[0].scope
			});
			return {
				sysId: response[0].sys_id,
				scopeString: response[0].scope,
				name: response[0].name
			};
		} else {
			logger.warn("Could not resolve scope info", { scopeInfo });
			return undefined;
		}
	} catch (error) {
		logger.error("Error resolving scope info", { scopeInfo, error });
		return undefined;
	}
}

/**
 * Helper function to resolve scope information to a sys_id
 *
 * @param scopeInfo - Can be one of the following:
 * - sys_id: Direct system ID of the scope
 * - scope: Technical ID of the scope (e.g., sn_ex_sp)
 * - name: Display name of the application scope (e.g., Employee Center)
 * @returns The sys_id of the resolved scope, or undefined if not found
 */
export async function resolveScopeToSysId(
	scopeInfo?: string,
	instanceUrl?: string
): Promise<string | undefined> {
	const resolved = await resolveScope(scopeInfo, instanceUrl);
	return resolved?.sysId;
}
