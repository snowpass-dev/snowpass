/**
 * Write guardrails: the checks every mutating tool call must pass before its
 * handler runs. Pure policy evaluation; nothing here touches the network or the
 * filesystem, so the dispatcher can call it on the hot path.
 */
import { getWritePolicy } from "../config/writePolicy.js";
import type { RegisteredTool } from "../toolsets/types.js";

export type GuardReason =
	| "write_disabled"
	| "scripting_disabled"
	| "table_denied"
	| "field_denied"
	| "scope_denied";

export type GuardResult =
	| { ok: true; target: WriteTarget }
	| { ok: false; reason: GuardReason; message: string; target: WriteTarget };

export interface WriteTarget {
	table?: string;
	sysId?: string;
	fields: string[];
	payload?: Record<string, unknown>;
}

export function describeWrite(tool: RegisteredTool, args: Record<string, unknown>): WriteTarget {
	const table = tool.writeTable ?? (typeof args.table === "string" ? args.table : undefined);
	const sysId =
		typeof args.sys_id === "string"
			? args.sys_id
			: typeof args.sysId === "string"
				? args.sysId
				: undefined;
	const data = (args.data ?? args.fields) as Record<string, unknown> | undefined;
	return {
		table,
		sysId,
		fields: data && typeof data === "object" ? Object.keys(data) : [],
		payload: data && typeof data === "object" ? data : undefined
	};
}

export function enforceToolGuard(tool: RegisteredTool, args: Record<string, unknown>): GuardResult {
	const target = describeWrite(tool, args);
	if (!tool.mutates) return { ok: true, target };

	const policy = getWritePolicy();
	if (!policy.writeEnabled) {
		return {
			ok: false,
			reason: "write_disabled",
			target,
			message: `Write operations are disabled (SNOWPASS_WRITE_ENABLED=false). "${tool.definition.name}" changes data; enable writes or use a read-only tool.`
		};
	}
	if (tool.requiresScripting && !policy.scriptingEnabled) {
		return {
			ok: false,
			reason: "scripting_disabled",
			target,
			message: `Script execution is disabled (SNOWPASS_SCRIPTING_ENABLED=false). Enable scripting to use "${tool.definition.name}".`
		};
	}

	const guard = tool.writeGuard ?? (target.table ? "table" : "none");
	const table = target.table?.toLowerCase();
	if (guard !== "none" && table) {
		if (policy.tableDenylist.has(table)) {
			return {
				ok: false,
				reason: "table_denied",
				target,
				message: `Writes to "${table}" are blocked by SNOWPASS_TABLE_DENYLIST.`
			};
		}
		if (
			guard === "table" &&
			policy.scopePrefixes.length > 0 &&
			!policy.scopePrefixes.some((p) => table.startsWith(p))
		) {
			return {
				ok: false,
				reason: "scope_denied",
				target,
				message: `Writes to "${table}" are blocked: not within an allowed scope prefix (${policy.scopePrefixes.join(", ")}).`
			};
		}
		for (const field of target.fields) {
			const f = field.toLowerCase();
			if (policy.fieldDenylist.has(f) || policy.fieldDenylist.has(`${table}.${f}`)) {
				return {
					ok: false,
					reason: "field_denied",
					target,
					message: `Writing field "${field}" on "${table}" is blocked by the built-in or configured field denylist.`
				};
			}
		}
	}
	return { ok: true, target };
}
