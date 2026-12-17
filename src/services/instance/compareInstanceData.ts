/**
 * Compare service for `compare_instance_data`.
 *
 * Fetches the same filtered table rows from two named instances through the
 * generic table service. The generic table service resolves each instance's
 * credentials through the unified instance-credentials path (`withAuthRetry`).
 * The fetched rows are then handed to the pure set-diff helper.
 */
import { getTableRecords } from "@services/table/index.js";
import {
	buildListParams,
	buildPaginationMeta,
	type ListMeta,
	type NormalizedPagination
} from "@utils/pagination.js";
import { setDiff, type InstanceDiff } from "@utils/instanceDiff.js";

export interface CompareInstanceDataInput {
	instanceUrlA: string;
	instanceUrlB: string;
	table: string;
	query?: string;
	fields?: string;
	match_by?: string;
	limit?: number;
	offset?: number;
}

export interface CompareInstanceDataResult {
	diff: InstanceDiff;
	page: NormalizedPagination;
	sourceMeta: {
		A: ListMeta;
		B: ListMeta;
	};
}

/** Ensure the match field is present when the caller selected a field subset. */
function includeMatchField(fields: string | undefined, matchBy: string): string | undefined {
	const trimmed = typeof fields === "string" ? fields.trim() : "";
	if (!trimmed) return undefined;

	const selected = trimmed
		.split(",")
		.map((field) => field.trim())
		.filter(Boolean);
	const normalized = selected.join(",");
	if (selected.includes(matchBy)) return normalized;
	return `${normalized},${matchBy}`;
}

/**
 * Fetch the same query from two instances and return a pure set-diff result.
 * Both requests run concurrently and use the same normalized pagination,
 * query, and fields.
 */
export async function compareInstanceData(
	input: CompareInstanceDataInput
): Promise<CompareInstanceDataResult> {
	const matchBy = (input.match_by ?? "sys_id").trim() || "sys_id";
	const fields = includeMatchField(input.fields, matchBy);
	const { params, page } = buildListParams({
		offset: input.offset,
		limit: input.limit,
		query: input.query,
		fields
	});

	const [recordsA, recordsB] = await Promise.all([
		getTableRecords(input.table, params, false, input.instanceUrlA),
		getTableRecords(input.table, params, false, input.instanceUrlB)
	]);

	return {
		diff: setDiff(recordsA, recordsB, matchBy),
		page,
		sourceMeta: {
			A: buildPaginationMeta({
				offset: page.offset,
				returned: recordsA.length,
				limit: page.limit,
				notes: page.notes
			}),
			B: buildPaginationMeta({
				offset: page.offset,
				returned: recordsB.length,
				limit: page.limit,
				notes: page.notes
			})
		}
	};
}
