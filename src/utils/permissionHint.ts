/**
 * Permission-error hint.
 *
 * A ServiceNow 403 can come from several independent layers, and the
 * instinctive fix (grant another role) is often the wrong one. When a tool
 * fails with a permission error, append a short pointer to the layers to
 * check and to the full guide resource.
 */
import type { ToolResult } from "../toolsets/types.js";

export const PERMISSION_GUIDE_URI = "guide://snowpass/permission-errors";

const PERMISSION_SIGNAL =
	/\b403\b|Insufficient rights|ACL Exception|security constraints|not authorized|Operation Against File .* is not allowed/i;

export const PERMISSION_HINT =
	"\n\nThis looks like a permission refusal. Check, in this order: " +
	"(1) the user's full role list (sys_user_has_role), since a read-only role such as snc_read_only blocks every write no matter what else is granted; " +
	"(2) the table and field ACLs (sys_security_acl) for the operation; " +
	"(3) if server code in a scoped app made the call, cross-scope access (sys_scope_privilege), which is separate from ACLs. " +
	`Read the resource ${PERMISSION_GUIDE_URI} for the full checklist.`;

export function isPermissionError(text: string): boolean {
	return PERMISSION_SIGNAL.test(text);
}

/** Return `result` with the hint appended to its first text block when it is a permission error. */
export function withPermissionHint(result: ToolResult): ToolResult {
	if (!result?.isError || !Array.isArray(result.content)) return result;
	const items = result.content as Array<{ type?: string; text?: unknown } | null>;
	const index = items.findIndex((item) => item?.type === "text" && typeof item.text === "string");
	if (index === -1) return result;
	const item = items[index] as { type: string; text: string };
	if (!isPermissionError(item.text) || item.text.includes(PERMISSION_GUIDE_URI)) return result;
	const content = [...result.content];
	content[index] = { ...item, text: item.text + PERMISSION_HINT };
	return { ...result, content };
}
