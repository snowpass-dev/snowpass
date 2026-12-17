/**
 * Attachment upload target check.
 *
 * Measured on a live instance: POST /api/now/attachment/file answers 201 and
 * creates a sys_attachment row for a record that does not exist, and even for
 * a table that does not exist. The upload "succeeds" and the file is
 * orphaned, so check the target first.
 */
import { getTableRecords } from "../../services/index.js";

/** An error message when the target record cannot be found, otherwise null. */
export async function attachmentTargetProblem(
	tableName: string,
	recordSysId: string,
	instanceUrl?: string
): Promise<string | null> {
	let found: unknown;
	try {
		found = await getTableRecords(
			tableName,
			{
				sysparm_query: `sys_id=${recordSysId}`,
				sysparm_fields: "sys_id",
				sysparm_limit: "1"
			},
			false,
			instanceUrl
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (/\b400\b|invalid table/i.test(message)) {
			return `Nothing was uploaded: "${tableName}" is not a table on this instance. ServiceNow would accept the file anyway and leave it attached to nothing.`;
		}
		// Permission or transport problems: let the upload itself report them.
		return null;
	}
	if (!Array.isArray(found) || found.length === 0) {
		return `Nothing was uploaded: ${tableName} has no record ${recordSysId} that you can see. ServiceNow would accept the file anyway and leave it attached to nothing.`;
	}
	return null;
}

/** A warning when the stored size differs from the bytes sent. */
export function sizeMismatch(sent: number, attachment: unknown): string | undefined {
	const stored = Number((attachment as { size_bytes?: unknown } | null)?.size_bytes);
	if (!Number.isFinite(stored) || stored === sent) return undefined;
	return `The instance stored ${stored} bytes but ${sent} were sent; the file may be truncated or re-encoded.`;
}
