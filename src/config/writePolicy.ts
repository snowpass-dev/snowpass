/**
 * Write safety policy, read from the environment on every call.
 *
 * This module deliberately does not import the config barrel: that module runs
 * dotenv at import time, which would make pure policy tests depend on the
 * developer's `.env` file.
 */

export interface WritePolicy {
	writeEnabled: boolean;
	scriptingEnabled: boolean;
	tableDenylist: Set<string>;
	fieldDenylist: Set<string>;
	scopePrefixes: string[];
	auditEnabled: boolean;
	auditLogPath?: string;
}

/** Credential fields no configuration can re-enable. */
const BUILTIN_FIELD_DENYLIST = [
	"password",
	"user_password",
	"sys_user.password",
	"sys_user.user_password"
];

function list(raw: string | undefined): string[] {
	return (raw ?? "")
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
}

/** Reads process.env on every call: tests and long-running HTTP servers can flip it. */
export function getWritePolicy(): WritePolicy {
	return {
		writeEnabled: process.env.SNOWPASS_WRITE_ENABLED !== "false",
		scriptingEnabled: process.env.SNOWPASS_SCRIPTING_ENABLED !== "false",
		tableDenylist: new Set(list(process.env.SNOWPASS_TABLE_DENYLIST)),
		fieldDenylist: new Set([
			...BUILTIN_FIELD_DENYLIST,
			...list(process.env.SNOWPASS_FIELD_DENYLIST)
		]),
		scopePrefixes: list(process.env.SNOWPASS_WRITE_SCOPE_PREFIX),
		auditEnabled: process.env.SNOWPASS_AUDIT_ENABLED !== "false",
		auditLogPath: process.env.SNOWPASS_AUDIT_LOG
	};
}
