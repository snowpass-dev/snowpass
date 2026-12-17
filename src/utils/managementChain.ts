/**
 * Management chain resolver for ServiceNow sys_user records.
 *
 * Walks the standard `sys_user.manager` reference upward (manager, then the
 * manager's manager, and so on) and builds a top-down hierarchy array plus an
 * ASCII tree. Needs no custom fields, so it works on any instance.
 *
 * Nothing here imports a credential service: callers pass in a lookup that
 * fetches sys_user rows by sys_id.
 */
import { logger } from "./logger.js";

/** Most managers walked above a user before the chain is cut off. */
export const MAX_MANAGEMENT_CHAIN_DEPTH = 10;

/** sys_user fields read for each manager on the chain. */
export const MANAGER_LOOKUP_FIELDS = "sys_id,name,manager";

/** Most sys_ids sent in one `sys_idIN` lookup. */
const LOOKUP_BATCH_SIZE = 100;

const SYS_ID_PATTERN = /^[0-9a-f]{32}$/i;

export interface ManagementChainEntry {
	level: number;
	name: string;
	sys_id: string;
}

export interface ManagementChainResult {
	management_chain: ManagementChainEntry[];
	management_chain_text: string;
}

/** Fetches sys_user rows (at least sys_id, name, manager) for the given sys_ids. */
export type UserLookup = (sysIds: string[]) => Promise<Record<string, any>[]>;

/**
 * Build a {@link UserLookup} on top of a sys_user Table API fetcher that takes
 * raw query params (e.g. `getUsers`).
 */
export function createSysUserLookup(
	fetchUsers: (params: Record<string, string>) => Promise<any[]>
): UserLookup {
	return (sysIds) =>
		fetchUsers({
			sysparm_query: `sys_idIN${sysIds.join(",")}`,
			sysparm_fields: MANAGER_LOOKUP_FIELDS,
			sysparm_limit: String(sysIds.length)
		});
}

/** Display text of a field that may be a plain value or a `{display_value, value}` object. */
function displayText(field: unknown): string {
	if (field === null || field === undefined) return "";
	if (typeof field === "object") {
		const obj = field as Record<string, unknown>;
		const text = obj.display_value ?? obj.value;
		return typeof text === "string" ? text : "";
	}
	return String(field);
}

/**
 * Read the sys_id out of a reference field in any Table API shape:
 * `{value}` (display_value=false/all), `{display_value, link}` with a
 * `/api/now/table/sys_user/<sys_id>` or `?sys_id=<sys_id>` link, or a bare
 * sys_id string. A bare non-sys_id string is a display name and yields "".
 */
export function getReferenceSysId(field: unknown): string {
	if (!field) return "";
	if (typeof field === "string") {
		return SYS_ID_PATTERN.test(field) ? field : "";
	}
	if (typeof field !== "object") return "";

	const obj = field as Record<string, unknown>;
	if (typeof obj.value === "string" && obj.value !== "") {
		return obj.value;
	}
	if (typeof obj.link === "string" && obj.link !== "") {
		try {
			const url = new URL(obj.link);
			const fromQuery = url.searchParams.get("sys_id");
			if (fromQuery) return fromQuery;
			const lastSegment = url.pathname.split("/").filter(Boolean).pop() ?? "";
			return SYS_ID_PATTERN.test(lastSegment) ? lastSegment : "";
		} catch {
			return "";
		}
	}
	return "";
}

/** The record's own sys_id (`sys_id`, or `user_sys_id` on current_user payloads). */
function ownSysId(record: Record<string, any>): string {
	return displayText(record.sys_id) || displayText(record.user_sys_id);
}

async function lookupInBatches(ids: string[], lookupUsers: UserLookup) {
	const rows: Record<string, any>[] = [];
	for (let i = 0; i < ids.length; i += LOOKUP_BATCH_SIZE) {
		const batch = await lookupUsers(ids.slice(i, i + LOOKUP_BATCH_SIZE));
		if (Array.isArray(batch)) rows.push(...batch);
	}
	return rows;
}

/**
 * Resolve the management chain of each record by walking `manager` upward.
 *
 * Managers are fetched one level at a time across all records, so a page of
 * users costs at most `maxDepth` lookup rounds and a shared manager is
 * fetched once. A walk stops at an empty reference, a cycle, `maxDepth`, or a
 * manager that can't be read; a failed lookup keeps the partial chain rather
 * than failing the caller.
 *
 * @param records - sys_user rows carrying a `manager` reference
 * @param lookupUsers - Fetches sys_user rows by sys_id
 * @param maxDepth - Most managers to walk above each user
 * @returns One chain result per record, in input order
 */
export async function resolveManagementChains(
	records: Record<string, any>[],
	lookupUsers: UserLookup,
	maxDepth: number = MAX_MANAGEMENT_CHAIN_DEPTH
): Promise<ManagementChainResult[]> {
	// sys_id -> fetched row, or null when looked up but not returned (ACL, deleted).
	const known = new Map<string, Record<string, any> | null>();

	let frontier = unique(records.map((record) => getReferenceSysId(record?.manager)));
	for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
		let rows: Record<string, any>[];
		try {
			rows = await lookupInBatches(frontier, lookupUsers);
		} catch (error) {
			logger.warn("Management chain lookup failed; returning the partial chain", {
				depth: depth + 1,
				error: error instanceof Error ? error.message : String(error)
			});
			break;
		}

		// Keep only rows that were asked for; anything else the lookup returned is ignored.
		const requested = new Set(frontier);
		const fetched = rows.filter((row) => row && requested.has(ownSysId(row)));
		for (const id of frontier) known.set(id, null);
		for (const row of fetched) known.set(ownSysId(row), row);

		frontier = unique(
			fetched.map((row) => getReferenceSysId(row.manager)).filter((id) => !known.has(id))
		);
	}

	return records.map((record) => buildChainResult(record, known, maxDepth));
}

/** Resolve the management chain of a single record. See {@link resolveManagementChains}. */
export async function resolveManagementChain(
	record: Record<string, any>,
	lookupUsers: UserLookup,
	maxDepth: number = MAX_MANAGEMENT_CHAIN_DEPTH
): Promise<ManagementChainResult> {
	const [result] = await resolveManagementChains([record], lookupUsers, maxDepth);
	return result;
}

function unique(ids: string[]): string[] {
	return [...new Set(ids.filter(Boolean))];
}

function buildChainResult(
	record: Record<string, any>,
	known: Map<string, Record<string, any> | null>,
	maxDepth: number
): ManagementChainResult {
	const bottomUp: Array<{ name: string; sys_id: string }> = [];
	const visited = new Set<string>();
	const selfId = record ? ownSysId(record) : "";
	if (selfId) visited.add(selfId);

	let reference: unknown = record?.manager;
	while (bottomUp.length < maxDepth) {
		const id = getReferenceSysId(reference);
		if (!id || visited.has(id)) break;
		visited.add(id);

		const row = known.get(id);
		if (!row) {
			// Not readable or not fetched: keep the name the reference carried, then stop.
			const name = displayText(reference);
			if (name) bottomUp.push({ name, sys_id: id });
			break;
		}

		bottomUp.push({ name: displayText(row.name) || displayText(reference) || id, sys_id: id });
		reference = row.manager;
	}

	const chain = bottomUp
		.reverse()
		.map((entry, index) => ({ level: index + 1, name: entry.name, sys_id: entry.sys_id }));

	return {
		management_chain: chain,
		management_chain_text: buildAsciiTree(chain)
	};
}

/**
 * Build an ASCII tree representation of the management chain (top-down).
 *
 * Example output:
 *   Ada Lovelace
 *   └─ Grace Hopper
 *      └─ Alan Turing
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
