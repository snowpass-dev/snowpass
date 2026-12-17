/**
 * Management chain parser for ServiceNow sys_user records.
 * Extracts u_mgmt_level1 through u_mgmt_level11 fields and builds
 * a structured hierarchy array + ASCII tree representation.
 */

/**
 * Management level fields on the sys_user table (ordered top-down)
 */
export const MGMT_LEVEL_FIELDS = [
	"u_mgmt_level1",
	"u_mgmt_level2",
	"u_mgmt_level3",
	"u_mgmt_level4",
	"u_mgmt_level5",
	"u_mgmt_level6",
	"u_mgmt_level7",
	"u_mgmt_level8",
	"u_mgmt_level9",
	"u_mgmt_level10",
	"u_mgmt_level11"
] as const;

/**
 * Returns the management level fields as a comma-separated string
 * for appending to sysparm_fields in API queries.
 */
export function getMgmtFieldsCsv(): string {
	return MGMT_LEVEL_FIELDS.join(",");
}

export interface ManagementChainEntry {
	level: number;
	name: string;
	sys_id: string;
}

export interface ManagementChainResult {
	management_chain: ManagementChainEntry[];
	management_chain_text: string;
}

/**
 * Extract sys_id from a ServiceNow reference link URL.
 * e.g. "https://example.service-now.com/sys_user?sys_id=abc123..." → "abc123..."
 */
function extractSysIdFromLink(link: string): string {
	try {
		const url = new URL(link);
		return url.searchParams.get("sys_id") ?? "";
	} catch {
		return "";
	}
}

/**
 * Parse management chain fields from a sys_user record.
 *
 * @param record - A sys_user record containing u_mgmt_level* fields
 * @returns Structured management chain array and ASCII tree text
 */
export function parseManagementChain(record: Record<string, any>): ManagementChainResult {
	const chain: ManagementChainEntry[] = [];

	for (let i = 0; i < MGMT_LEVEL_FIELDS.length; i++) {
		const field = MGMT_LEVEL_FIELDS[i];
		const value = record[field];

		// Skip empty, null, or string-empty values
		if (!value || value === "" || (typeof value === "object" && !value.display_value)) {
			continue;
		}

		const level = i + 1;
		const name = typeof value === "object" ? (value.display_value ?? "") : String(value);
		const sysId =
			typeof value === "object" && value.link ? extractSysIdFromLink(value.link) : "";

		if (name) {
			chain.push({ level, name, sys_id: sysId });
		}
	}

	return {
		management_chain: chain,
		management_chain_text: buildAsciiTree(chain)
	};
}

/**
 * Build an ASCII tree representation of the management chain.
 *
 * Example output:
 *   Amit Zavery (NOW)
 *   └─ Pat Casey (NOW)
 *      └─ Joe Davis (NOW)
 *         └─ Sumeet Mathur (NOW)
 */
function buildAsciiTree(chain: ManagementChainEntry[]): string {
	if (chain.length === 0) return "";

	const lines: string[] = [];
	for (let i = 0; i < chain.length; i++) {
		if (i === 0) {
			lines.push(chain[i].name);
		} else {
			const indent = "   ".repeat(i - 1);
			lines.push(`${indent}└─ ${chain[i].name}`);
		}
	}

	return lines.join("\n");
}

/**
 * Strip raw u_mgmt_level* fields from a record to keep the response clean.
 */
export function stripMgmtLevelFields(record: Record<string, any>): Record<string, any> {
	const cleaned = { ...record };
	for (const field of MGMT_LEVEL_FIELDS) {
		delete cleaned[field];
	}
	return cleaned;
}
