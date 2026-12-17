/**
 * ACL Operations for App Creator
 * Handles ACL management operations
 */
import { logger } from "../../../../utils/index.js";
import { performAppCreatorAction } from "../../../../services/appcreator/index.js";
import {
	AclAddParams,
	ResolvedAclParams,
	AccessControlDefinition,
	AppCreatorActionParams
} from "../types.js";
import { resolveRoleSysId } from "../resolvers.js";

/**
 * Resolve role IDs for ACL operations
 */
export async function resolveAclRoles(
	acls: AclAddParams,
	scopeStr?: string,
	instanceUrl?: string
): Promise<ResolvedAclParams> {
	if (!acls?.accessControls?.length) {
		return { accessControls: [] };
	}

	const resolvedControls = [] as Array<{ roleSysId: string; permissions: any }>;

	for (const ac of acls.accessControls) {
		// Normalize role name with scope prefix if missing (e.g., admin -> x_scope.admin)
		let roleNameInput = ac.roleName as string | undefined;
		if (roleNameInput && scopeStr) {
			const rn = roleNameInput.trim();
			if (!(rn.startsWith(`${scopeStr}.`) || rn.startsWith(`${scopeStr}_`))) {
				roleNameInput = `${scopeStr}.${rn}`;
			}
		}

		const roleId = await resolveRoleSysId(ac.roleSysId, roleNameInput, instanceUrl);

		if (!ac.permissions || typeof ac.permissions !== "object") {
			throw new Error("Each access control must include a permissions object");
		}

		resolvedControls.push({ roleSysId: roleId, permissions: ac.permissions });
	}

	return { accessControls: resolvedControls };
}

/**
 * Handle ACL addition operation
 */
export async function handleAclAddition(params: AppCreatorActionParams): Promise<any> {
	if (!params.table) {
		throw new Error("Table name is required for ACL addition operation");
	}

	if (!params.addAcls) {
		throw new Error("ACL parameters are required for ACL addition operation");
	}

	logger.info("Handling ACL addition operation", {
		appScopeSysId: params.appScopeSysId,
		table: params.table,
		aclCount: params.addAcls.accessControls?.length || 0
	});

	return performAppCreatorAction({
		action: "add_acls",
		appScopeSysId: params.appScopeSysId,
		table: params.table,
		addAcls: params.addAcls,
		waitForCompletion: params.waitForCompletion,
		pollEveryMs: params.pollEveryMs,
		timeoutMs: params.timeoutMs,
		instanceUrl: params.instanceUrl
	});
}
