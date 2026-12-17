/**
 * ServiceNow mandatory fields - dictionary and data-policy sources
 */
import { getTableRecords } from "./tableGet.js";

/**
 * A field the platform requires, and where that requirement comes from.
 */
export interface MandatoryField {
	field: string;
	source: "dictionary" | "data_policy";
	label?: string;
	type?: string;
	applies_when?: string;
	policy?: string;
}

/**
 * Fields marked mandatory in the dictionary, which apply to every write.
 */
export async function getDictionaryMandatoryFields(
	table: string,
	instanceUrl?: string
): Promise<MandatoryField[]> {
	const records = await getTableRecords(
		"sys_dictionary",
		{
			sysparm_query: `name=${table}^mandatory=true`,
			sysparm_fields: "element,column_label,internal_type,mandatory,read_only"
		},
		false,
		instanceUrl
	);

	return records.map((record) => ({
		field: record.element,
		source: "dictionary" as const,
		label: record.column_label,
		type: record.internal_type
	}));
}

/**
 * Read a field that may arrive either as a scalar or as a reference
 * `{ link, value }` object, and return the stored id. Anything else is
 * undefined: a caller must never join `[object Object]` into a query.
 */
function referenceId(raw: unknown): string | undefined {
	if (typeof raw === "string") {
		const value = raw.trim();
		return value === "" ? undefined : value;
	}
	if (raw == null || typeof raw !== "object") return undefined;
	const value = (raw as { value?: unknown }).value;
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Fields made mandatory by an active data policy. Each policy carries a
 * condition, so the field only applies when that condition matches the record.
 */
export async function getDataPolicyMandatoryFields(
	table: string,
	instanceUrl?: string
): Promise<MandatoryField[]> {
	const rules = await getTableRecords(
		"sys_data_policy_rule",
		{
			sysparm_query: `table=${table}^mandatory=true`,
			sysparm_fields: "field,sys_data_policy"
		},
		false,
		instanceUrl
	);

	// Both columns are references, so on this API they can come back as
	// `{ link, value }`. Keep only rules that name a policy and a field.
	const usableRules = rules
		.map((rule) => ({
			field: referenceId(rule.field),
			policyId: referenceId(rule.sys_data_policy)
		}))
		.filter(
			(rule): rule is { field: string; policyId: string } =>
				rule.field !== undefined && rule.policyId !== undefined
		);

	const policyIds = [...new Set(usableRules.map((rule) => rule.policyId))];
	if (policyIds.length === 0) {
		return [];
	}

	const policies = await getTableRecords(
		"sys_data_policy2",
		{
			sysparm_query: `sys_idIN${policyIds.join(",")}`,
			sysparm_fields: "sys_id,short_description,conditions,active"
		},
		false,
		instanceUrl
	);

	const activePolicies = new Map<string, any>();
	for (const policy of policies) {
		if (policy.active === "true") {
			activePolicies.set(policy.sys_id, policy);
		}
	}

	return usableRules
		.filter((rule) => activePolicies.has(rule.policyId))
		.map((rule) => {
			const policy = activePolicies.get(rule.policyId);
			const conditions =
				typeof policy.conditions === "string" ? policy.conditions.trim() : "";

			return {
				field: rule.field,
				source: "data_policy" as const,
				policy: policy.short_description,
				applies_when: conditions || "always"
			};
		});
}

/**
 * Both mandatory-field sources for a table, kept separate so a caller can
 * explain why each field is required.
 */
export async function getMandatoryFields(
	table: string,
	instanceUrl?: string
): Promise<{ table: string; dictionary: MandatoryField[]; data_policy: MandatoryField[] }> {
	const dictionary = await getDictionaryMandatoryFields(table, instanceUrl);
	const data_policy = await getDataPolicyMandatoryFields(table, instanceUrl);

	return { table, dictionary, data_policy };
}
