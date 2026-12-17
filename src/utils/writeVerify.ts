/**
 * Post-write verification.
 *
 * The Table API answers a write with HTTP 200 and the saved record even
 * when it ignored part of the request. Measured on a live instance:
 * - a field that does not exist is dropped without error;
 * - a read-only field (sys_created_on) keeps its old value without error;
 * - journal fields (work_notes, comments) always come back "", even when
 *   the entry was written, so they must be checked in sys_journal_field.
 * The write response already reflects what was stored (it matched a fresh
 * read exactly), so comparing against it needs no extra request except for
 * journal fields.
 */
import { getTableRecords } from "../services/table/tableGet.js";
import { getTableColumns, isJournalType, type ColumnMap } from "./tableSchema.js";
import { logger, getErrorMessage } from "./index.js";

export interface WriteVerification {
	/** True when every field sent was stored as sent. */
	verified: boolean;
	/** Fields the instance dropped because they do not exist on the table. */
	ignored: string[];
	/** Fields whose stored value differs from the value sent. */
	changed: { field: string; sent: string; stored: string; note?: string }[];
	/** Journal fields: whether a matching entry was found. */
	journal: { field: string; recorded: boolean | "unknown" }[];
	/** Plain-language summary for the agent, present only when something is off. */
	warning?: string;
}

const SYS_ID = /^[0-9a-f]{32}$/;
/** Types whose stored value is not comparable to what was sent. */
const OPAQUE_TYPES = new Set(["password", "password2", "encrypted_text"]);

function storedValue(raw: unknown): string {
	if (raw && typeof raw === "object" && "value" in (raw as Record<string, unknown>)) {
		return String((raw as { value: unknown }).value ?? "");
	}
	return raw === null || raw === undefined ? "" : String(raw);
}

function sameValue(sent: string, stored: string, type: string | undefined): boolean {
	if (sent === stored) return true;
	// Dates sent without a time are stored with one.
	if ((type === "glide_date_time" || type === "due_date") && stored.startsWith(sent)) return true;
	// Numbers sent as 1.0 / 01 compare numerically.
	if ((type === "integer" || type === "decimal" || type === "float") && sent.trim() !== "") {
		return Number(sent) === Number(stored);
	}
	return false;
}

async function journalRecorded(
	sysId: string,
	field: string,
	value: string,
	instanceUrl?: string
): Promise<boolean | "unknown"> {
	try {
		const entries = await getTableRecords(
			"sys_journal_field",
			{
				sysparm_query: `element_id=${sysId}^element=${field}^ORDERBYDESCsys_created_on`,
				sysparm_fields: "value",
				sysparm_limit: "5"
			},
			false,
			instanceUrl
		);
		return (
			Array.isArray(entries) &&
			entries.some((e) => storedValue(e?.value).trim() === value.trim())
		);
	} catch (error) {
		logger.debug("Journal check failed", { field, error: getErrorMessage(error) });
		return "unknown";
	}
}

/**
 * Compare what was sent with what the instance stored.
 *
 * `saved` is the record returned by the POST/PATCH. `columns` is optional;
 * when omitted it is looked up (cached) and the type-aware comparisons and
 * journal checks are used when available.
 */
export async function verifyWrite(args: {
	table: string;
	sysId: string;
	sent: Record<string, unknown>;
	saved: Record<string, unknown> | null | undefined;
	instanceUrl?: string;
	columns?: ColumnMap | null;
}): Promise<WriteVerification> {
	const { table, sysId, sent, saved, instanceUrl } = args;
	const columns =
		args.columns !== undefined ? args.columns : await getTableColumns(table, instanceUrl);
	const result: WriteVerification = { verified: true, ignored: [], changed: [], journal: [] };
	if (!saved || typeof saved !== "object") return result;

	for (const [field, value] of Object.entries(sent)) {
		if (value === undefined) continue;
		const type = columns?.get(field)?.internalType;
		const sentText = storedValue(value);

		if (isJournalType(type)) {
			if (sentText.trim() === "") continue;
			result.journal.push({
				field,
				recorded: await journalRecorded(sysId, field, sentText, instanceUrl)
			});
			continue;
		}

		const knownField = field in saved || (columns ? columns.has(field) : false);
		if (!knownField) {
			result.ignored.push(field);
			continue;
		}
		if (!(field in saved) || (type && OPAQUE_TYPES.has(type))) continue;

		const stored = storedValue(saved[field]);
		if (sameValue(sentText, stored, type)) continue;

		const isReference = type === "reference" || (columns === null && SYS_ID.test(stored));
		result.changed.push({
			field,
			sent: sentText,
			stored,
			note:
				isReference && !SYS_ID.test(sentText)
					? "Reference fields store a sys_id; check it points at the record you meant."
					: "Not stored as sent: the field may be read-only, or a business rule, ACL or data policy changed it."
		});
	}

	const problems: string[] = [];
	if (result.ignored.length) {
		problems.push(
			`${result.ignored.join(", ")} ${result.ignored.length === 1 ? "is not a field" : "are not fields"} on ${table}; ServiceNow dropped ${result.ignored.length === 1 ? "it" : "them"} without an error.`
		);
	}
	if (result.changed.length) {
		problems.push(
			`${result.changed.map((c) => c.field).join(", ")} did not store the value sent.`
		);
	}
	const missingJournal = result.journal.filter((j) => j.recorded === false);
	if (missingJournal.length) {
		problems.push(
			`No ${missingJournal.map((j) => j.field).join(", ")} entry with that text was found in sys_journal_field.`
		);
	}
	if (problems.length) {
		result.verified = false;
		result.warning = `The write returned success but did not fully apply. ${problems.join(" ")}`;
	}
	return result;
}
