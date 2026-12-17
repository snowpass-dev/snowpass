/**
 * Pre-write value checks for choice and reference fields.
 *
 * Measured on a live instance:
 * - a choice value that is neither a valid value nor an exact label is
 *   ignored without an error (the field keeps its old value);
 * - a 32-character sys_id that matches no record is stored as-is, leaving a
 *   reference to nothing (write verification cannot see this, because the
 *   stored value equals the value sent);
 * - a display value in a reference field is resolved by the instance.
 *
 * So: refuse choice values that cannot match, map exact labels to values
 * (and say so), and check that referenced records exist and that a display
 * value names exactly one record.
 */
import { getTableRecords } from "../services/table/tableGet.js";
import type { ColumnMap } from "./tableSchema.js";
import { logger, getErrorMessage } from "./index.js";

const SYS_ID = /^[0-9a-f]{32}$/;
/** Choice types with a fixed list; 2 ("suggestion") accepts free text. */
const FIXED_CHOICE_TYPES = new Set([1, 3]);

export interface ValueCheckResult {
	/** Data to send, with exact choice labels mapped to their values. */
	data: Record<string, unknown>;
	/** What was changed and why. */
	notes: string[];
	/** Problems that should stop the write. */
	errors: string[];
}

function escapeQueryValue(value: string): string {
	return value.replace(/\^/g, "^^");
}

export async function checkWriteValues(
	data: Record<string, unknown>,
	columns: ColumnMap | null,
	instanceUrl?: string
): Promise<ValueCheckResult> {
	const result: ValueCheckResult = { data: { ...data }, notes: [], errors: [] };
	if (!columns) return result;

	for (const [field, raw] of Object.entries(data)) {
		const column = columns.get(field);
		if (!column || raw === null || raw === undefined) continue;
		if (typeof raw === "object") continue;
		const value = String(raw);
		if (value === "") continue;

		if (column.choices && FIXED_CHOICE_TYPES.has(column.choiceType ?? -1)) {
			if (column.choices.some((c) => c.value === value)) continue;
			const byLabel = column.choices.filter(
				(c) => c.label.toLowerCase() === value.toLowerCase()
			);
			if (byLabel.length === 1) {
				result.data[field] = byLabel[0].value;
				result.notes.push(
					`${field}: label "${value}" sent as its value "${byLabel[0].value}".`
				);
				continue;
			}
			const valid = column.choices
				.slice(0, 25)
				.map((c) => (c.label === c.value ? c.value : `${c.value} (${c.label})`))
				.join(", ");
			result.errors.push(
				`${field}: "${value}" is not a valid choice, and ServiceNow would ignore it without an error. Valid values: ${valid}${column.choices.length > 25 ? ", ..." : ""}.`
			);
			continue;
		}

		if (column.internalType === "reference" && column.reference) {
			try {
				if (SYS_ID.test(value)) {
					const found = await getTableRecords(
						column.reference,
						{
							sysparm_query: `sys_id=${value}`,
							sysparm_fields: "sys_id",
							sysparm_limit: "1"
						},
						false,
						instanceUrl
					);
					if (!Array.isArray(found) || found.length === 0) {
						result.errors.push(
							`${field}: no ${column.reference} record has sys_id ${value} (or you cannot read it). ServiceNow would store it anyway, leaving a reference to nothing.`
						);
					}
				} else if (column.referenceDisplayField) {
					const matches = await getTableRecords(
						column.reference,
						{
							sysparm_query: `${column.referenceDisplayField}=${escapeQueryValue(value)}`,
							sysparm_fields: `sys_id,${column.referenceDisplayField}`,
							sysparm_limit: "3"
						},
						false,
						instanceUrl
					);
					const count = Array.isArray(matches) ? matches.length : 0;
					if (count === 0) {
						result.errors.push(
							`${field}: no ${column.reference} record has ${column.referenceDisplayField} "${value}". Pass a sys_id or an exact ${column.referenceDisplayField}.`
						);
					} else if (count > 1) {
						result.errors.push(
							`${field}: more than one ${column.reference} record has ${column.referenceDisplayField} "${value}"; pass the sys_id of the one you mean.`
						);
					} else {
						// Send the sys_id the name resolved to, so what is stored
						// can be compared with what was sent.
						const sysId = String((matches as { sys_id?: unknown }[])[0].sys_id ?? "");
						if (SYS_ID.test(sysId)) {
							result.data[field] = sysId;
							result.notes.push(
								`${field}: "${value}" sent as ${column.reference} ${sysId}.`
							);
						}
					}
				}
			} catch (error) {
				// A failed lookup is not proof the value is wrong; leave it to
				// write verification.
				logger.debug("Reference check skipped", { field, error: getErrorMessage(error) });
			}
		}
	}
	return result;
}
