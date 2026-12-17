/**
 * Helpers shared by the identity tools (get_me / get_user). Nothing here
 * imports a credential service — each tool passes in its service function.
 */
import { buildListParams, type NormalizedPagination } from "./pagination.js";
import { createSysUserLookup, resolveManagementChains } from "./managementChain.js";

const DEFAULT_USER_FIELDS =
	"sys_id,name,email,user_name,title,department,manager,location,phone,active";

export const includeManagementChainProperty = {
	type: "boolean",
	description:
		"Include management hierarchy chain in the response. Set to false for minimal user details only.",
	default: true
} as const;

/** Input schema properties for user search, minus any instance targeting */
export const userSearchProperties = {
	name: {
		type: "string",
		description: "Name or partial name to search for (uses LIKE matching)"
	},
	email: {
		type: "string",
		description: "Email address to filter by (exact match)",
		nullable: true
	},
	limit: {
		type: "number",
		description:
			"Maximum number of records to return (default: 20; values above 100 are clamped to 100 and reported in meta.notes)",
		default: 20,
		nullable: true
	},
	offset: {
		type: "number",
		description: "Number of records to skip for pagination (default: 0)",
		default: 0,
		nullable: true
	},
	order_by: {
		type: "string",
		description: "Field to order results by, e.g. 'sys_updated_on' (optional)",
		nullable: true
	},
	order_dir: {
		type: "string",
		enum: ["asc", "desc"],
		description: "Order direction for order_by (default: 'asc')",
		default: "asc",
		nullable: true
	},
	fields: {
		type: "string",
		description: "Comma-separated fields to retrieve",
		nullable: true
	},
	include_management_chain: includeManagementChainProperty
};

export interface IUserSearchArgs {
	name: string;
	email?: string;
	limit?: number;
	offset?: number;
	order_by?: string;
	order_dir?: "asc" | "desc";
	fields?: string;
	include_management_chain?: boolean;
}

/**
 * Strip ServiceNow encoded-query operator characters from a user-supplied value
 * to prevent condition injection via ^, ^OR, ^NQ etc.
 */
export function sanitizeQueryValue(value: string): string {
	return value.replace(/\^/g, "");
}

/**
 * Run a sys_user search: build the query and page params, fetch through the
 * caller's fetcher, and resolve each user's management chain (by walking the
 * `manager` reference) when requested.
 *
 * @param args - User search arguments
 * @param fetchUsers - The sys_user fetch to run
 * @returns Matching users and the page info for formatListResponse
 */
export async function searchUsers(
	args: IUserSearchArgs,
	fetchUsers: (params: Record<string, string>) => Promise<any[]>
): Promise<{ data: any[]; page: NormalizedPagination }> {
	const {
		name,
		email,
		limit = 20,
		offset = 0,
		order_by,
		order_dir = "asc",
		fields,
		include_management_chain: includeManagementChain = true
	} = args;

	let processedFields = fields && fields.trim() !== "" ? fields.trim() : DEFAULT_USER_FIELDS;

	// The chain walk starts from `manager`; request it if the caller's fields omit it
	// and drop it again afterwards so the response carries only what was asked for.
	const requestedFields = processedFields.split(",").map((f) => f.trim());
	const addedManagerField = includeManagementChain && !requestedFields.includes("manager");
	if (addedManagerField) {
		processedFields += ",manager";
	}

	let query = `nameLIKE${sanitizeQueryValue(name)}`;
	if (email) {
		query += `^email=${sanitizeQueryValue(email)}`;
	}

	const { params, page } = buildListParams({
		query,
		fields: processedFields,
		offset,
		limit,
		order_by,
		order_dir
	});
	let data = await fetchUsers(params);

	// Enrich each user record with its resolved management chain
	if (includeManagementChain && Array.isArray(data)) {
		const chains = await resolveManagementChains(data, createSysUserLookup(fetchUsers));
		data = data.map((user: Record<string, any>, index) => {
			const enriched: Record<string, any> = { ...user, ...chains[index] };
			if (addedManagerField) delete enriched.manager;
			return enriched;
		});
	}

	return { data, page };
}
