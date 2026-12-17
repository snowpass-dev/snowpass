/**
 * Resolver functions for App Creator Table Operations
 * Handles resolving IDs and references
 */
import { getTableRecords, getTableRecord } from "../../../services/table/tableGet.js";

/**
 * Resolve application scope sys_id from provided identifiers.
 * Priority: explicit sys_id -> appScope string -> appName lookup via sys_app -> fallback by name on sys_scope.
 */
export async function resolveAppScopeSysId(
	appScopeSysId?: string | null,
	appName?: string | null,
	appScope?: string | null,
	instanceUrl?: string
): Promise<string> {
	const explicit = appScopeSysId?.trim();
	if (explicit) return explicit;

	const findScopeByScope = async (scopeStr: string) => {
		const rows = await getTableRecords(
			"sys_scope",
			{
				sysparm_query: `scope=${scopeStr}`,
				sysparm_fields: "sys_id,scope,name",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
		if (rows && rows.length > 0) {
			const r: any = rows[0];
			return r.sys_id as string;
		}
		return null;
	};

	const findScopeByName = async (name: string) => {
		const rows = await getTableRecords(
			"sys_scope",
			{
				sysparm_query: `name=${name}`,
				sysparm_fields: "sys_id,scope,name",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
		if (rows && rows.length > 0) {
			const r: any = rows[0];
			return r.sys_id as string;
		}
		return null;
	};

	const scopeStr = appScope?.trim();
	if (scopeStr) {
		const viaScope = await findScopeByScope(scopeStr);
		if (viaScope) return viaScope;
		const viaName = await findScopeByName(scopeStr);
		if (viaName) return viaName;
	}

	const name = appName?.trim();
	if (name) {
		const apps = await getTableRecords(
			"sys_app",
			{
				sysparm_query: `name=${name}`,
				sysparm_fields: "sys_id,scope,sys_scope",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
		if (apps && apps.length > 0) {
			const app: any = apps[0];
			const refScope = app.sys_scope?.value as string | undefined;
			if (refScope) return refScope;
			const scopeFromStr = (app.scope as string | undefined)?.trim();
			if (scopeFromStr) {
				const viaScope = await findScopeByScope(scopeFromStr);
				if (viaScope) return viaScope;
			}
		}

		const viaName = await findScopeByName(name);
		if (viaName) return viaName;
	}

	throw new Error(
		"Unable to resolve application scope sys_id. Provide appScopeSysId, or specify a valid appName/appScope."
	);
}

/**
 * Resolve role sys_id from roleName if needed
 */
export async function resolveRoleSysId(
	roleSysId?: string | null,
	roleName?: string | null,
	instanceUrl?: string
): Promise<string> {
	const explicit = roleSysId?.trim();
	if (explicit) return explicit;
	const name = roleName?.trim();
	if (!name) {
		throw new Error("Each access control must include either roleName or roleSysId");
	}
	const rows = await getTableRecords(
		"sys_user_role",
		{
			sysparm_query: `name=${name}`,
			sysparm_fields: "sys_id,name",
			sysparm_limit: "1"
		},
		false,
		instanceUrl
	);
	if (rows && rows.length > 0) {
		const r: any = rows[0];
		return r.sys_id as string;
	}
	throw new Error(`Unable to resolve role sys_id for role name: ${name}`);
}

/**
 * Fetch scope record and string from sys_id
 */
export async function fetchScopeRecord(
	scopeSysId: string,
	instanceUrl?: string
): Promise<{
	scopeRecord: any;
	scopeStr: string | undefined;
}> {
	const scopeRecord: any = await getTableRecord(
		"sys_scope",
		scopeSysId,
		{ sysparm_fields: "scope,name" },
		false,
		instanceUrl
	).catch(() => null);

	const scopeStr: string | undefined = scopeRecord?.scope as string | undefined;

	return { scopeRecord, scopeStr };
}

/**
 * Normalize table name with scope prefix if needed
 */
export function normalizeTableName(tableName: string, scopeStr?: string): string {
	if (!scopeStr) return tableName;

	const tname = String(tableName).trim();
	if (!(tname.startsWith(`${scopeStr}_`) || tname.startsWith(`${scopeStr}.`))) {
		return `${scopeStr}_${tname}`;
	}

	return tname;
}

/**
 * Normalize role name with scope prefix if needed
 */
export function normalizeRoleName(roleName: string, scopeStr?: string): string {
	if (!scopeStr) return roleName;

	const rn = roleName.trim();
	if (!(rn.startsWith(`${scopeStr}.`) || rn.startsWith(`${scopeStr}_`))) {
		return `${scopeStr}.${rn}`;
	}

	return rn;
}
