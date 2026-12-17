import { logger } from "./index.js";
import { getTableRecords } from "../services/index.js";

/**
 * ServiceNow table resolution errors
 */
export class TableResolutionError extends Error {
	constructor(
		message: string,
		public readonly tableInfo: string,
		public readonly cause?: Error
	) {
		super(message);
		this.name = "TableResolutionError";
	}
}

/**
 * Validation result for table info input
 */
interface ValidationResult {
	isValid: boolean;
	sanitized?: string;
	error?: string;
}

/**
 * ServiceNow table record from sys_db_object
 */
interface TableRecord {
	name: string;
	label: string;
	sys_id: string;
}

/**
 * Validates and sanitizes table information input
 *
 * @param tableInfo - Raw input to validate
 * @returns Validation result with sanitized input or error
 */
function validateTableInfo(tableInfo?: string): ValidationResult {
	if (!tableInfo || typeof tableInfo !== "string") {
		return { isValid: false, error: "Table info must be a non-empty string" };
	}

	const trimmed = tableInfo.trim();
	if (!trimmed) {
		return { isValid: false, error: "Table info cannot be empty or whitespace only" };
	}

	// Check for potentially dangerous characters
	if (/[;&|<>'"\\]/.test(trimmed)) {
		return { isValid: false, error: "Table info contains invalid characters" };
	}

	// Validate length (ServiceNow table names are typically < 80 chars)
	if (trimmed.length > 100) {
		return { isValid: false, error: "Table info exceeds maximum length" };
	}

	return { isValid: true, sanitized: trimmed };
}

/**
 * Determines if input looks like a ServiceNow sys_id
 *
 * @param input - String to check
 * @returns True if input matches sys_id pattern
 */
function isSysId(input: string): boolean {
	return /^[0-9a-f]{32}$/i.test(input);
}

/**
 * Queries sys_db_object table with proper error handling
 *
 * @param query - ServiceNow encoded query
 * @param context - Context for logging/errors
 * @returns Array of table records or null if none found
 */
async function queryTableObject(
	query: string,
	context: string,
	instanceUrl?: string
): Promise<TableRecord[] | null> {
	try {
		logger.debug(`Querying sys_db_object: ${context}`, { query });

		const response = await getTableRecords(
			"sys_db_object",
			{
				sysparm_query: query,
				sysparm_fields: "name,label,sys_id",
				sysparm_limit: "5" // Allow multiple matches for fuzzy search
			},
			false,
			instanceUrl
		);

		if (!Array.isArray(response)) {
			logger.warn(`Invalid response format from sys_db_object query: ${context}`, {
				response: typeof response
			});
			return null;
		}

		return response.length > 0 ? (response as TableRecord[]) : null;
	} catch (error) {
		logger.error(`Error querying sys_db_object: ${context}`, {
			query,
			error: error instanceof Error ? error.message : String(error)
		});
		throw new TableResolutionError(
			`Failed to query sys_db_object: ${context}`,
			query,
			error instanceof Error ? error : new Error(String(error))
		);
	}
}

/**
 * Enhanced table resolver with comprehensive error handling and validation
 *
 * @param tableInfo - Table name, label, or sys_id
 * @returns Resolved table name or null if not found
 * @throws TableResolutionError for validation or API errors
 */
export async function resolveTableToName(
	tableInfo?: string,
	instanceUrl?: string
): Promise<string | null> {
	// Validate input
	const validation = validateTableInfo(tableInfo);
	if (!validation.isValid) {
		throw new TableResolutionError(validation.error!, tableInfo || "undefined");
	}

	const sanitizedInput = validation.sanitized!;

	try {
		// Strategy 1: Check if it's a sys_id (most specific)
		if (isSysId(sanitizedInput)) {
			logger.debug("Resolving table by sys_id", { tableInfo: sanitizedInput });

			const records = await queryTableObject(
				`sys_id=${sanitizedInput}`,
				"sys_id lookup",
				instanceUrl
			);

			if (records && records.length > 0) {
				logger.info("Table resolved by sys_id", {
					input: sanitizedInput,
					resolved: records[0].name,
					label: records[0].label
				});
				return records[0].name;
			}
		}

		// Strategy 2: Compound query for exact matches (name OR label)
		logger.debug("Resolving table by name or label", { tableInfo: sanitizedInput });

		const exactQuery = `name=${sanitizedInput}^ORlabel=${sanitizedInput}`;
		const exactRecords = await queryTableObject(
			exactQuery,
			"exact name/label lookup",
			instanceUrl
		);

		if (exactRecords && exactRecords.length > 0) {
			const record = exactRecords[0];
			const matchType = record.name === sanitizedInput ? "name" : "label";

			logger.info("Table resolved by exact match", {
				input: sanitizedInput,
				resolved: record.name,
				label: record.label,
				matchType
			});
			return record.name;
		}

		// Strategy 3: Suffix match on name (handles scope-prefixed tables)
		logger.debug("Attempting suffix match on name", { tableInfo: sanitizedInput });

		const suffixQuery = `nameLIKE${sanitizedInput}`;
		const suffixRecords = await queryTableObject(
			suffixQuery,
			"suffix name search",
			instanceUrl
		);

		if (suffixRecords && suffixRecords.length > 0) {
			// Prefer records where the name ends with the input (exact suffix match)
			const exactSuffix = suffixRecords.find((r) => r.name.endsWith(sanitizedInput));
			const record = exactSuffix || suffixRecords[0];

			logger.info("Table resolved by name suffix match", {
				input: sanitizedInput,
				resolved: record.name,
				label: record.label,
				totalMatches: suffixRecords.length
			});

			if (suffixRecords.length > 1) {
				logger.warn("Multiple suffix matches found, using best match", {
					input: sanitizedInput,
					matches: suffixRecords.map((r) => ({ name: r.name, label: r.label }))
				});
			}

			return record.name;
		}

		// Strategy 4: Fuzzy search on label (last resort)
		logger.debug("Attempting fuzzy label search", { tableInfo: sanitizedInput });

		const fuzzyQuery = `labelLIKE${sanitizedInput}`;
		const fuzzyRecords = await queryTableObject(fuzzyQuery, "fuzzy label search", instanceUrl);

		if (fuzzyRecords && fuzzyRecords.length > 0) {
			const record = fuzzyRecords[0];

			logger.info("Table resolved by fuzzy label match", {
				input: sanitizedInput,
				resolved: record.name,
				label: record.label,
				totalMatches: fuzzyRecords.length
			});

			if (fuzzyRecords.length > 1) {
				logger.warn("Multiple fuzzy matches found, using first result", {
					input: sanitizedInput,
					matches: fuzzyRecords.map((r) => ({ name: r.name, label: r.label }))
				});
			}

			return record.name;
		}

		// No matches found
		logger.warn("Could not resolve table info to any table", {
			tableInfo: sanitizedInput
		});
		return null;
	} catch (error) {
		if (error instanceof TableResolutionError) {
			throw error; // Re-throw our custom errors
		}

		// Wrap unexpected errors
		throw new TableResolutionError(
			"Unexpected error during table resolution",
			sanitizedInput,
			error instanceof Error ? error : new Error(String(error))
		);
	}
}

/**
 * Batch resolver for multiple tables (more efficient for multiple lookups)
 *
 * @param tableInfos - Array of table identifiers
 * @returns Map of input to resolved table name (or null if not found)
 */
export async function resolveMultipleTables(
	tableInfos: string[]
): Promise<Map<string, string | null>> {
	const results = new Map<string, string | null>();

	// Validate all inputs first
	const validInputs = tableInfos.filter((info) => {
		const validation = validateTableInfo(info);
		if (!validation.isValid) {
			results.set(info, null);
			logger.warn("Invalid table info in batch resolution", {
				input: info,
				error: validation.error
			});
			return false;
		}
		return true;
	});

	if (validInputs.length === 0) {
		return results;
	}

	try {
		// Build compound query for all valid inputs
		const queries = validInputs.map((info) => {
			const sanitized = validateTableInfo(info).sanitized!;
			return `(name=${sanitized}^ORlabel=${sanitized})`;
		});

		const compoundQuery = queries.join("^OR");
		const records = await queryTableObject(compoundQuery, "batch table lookup");

		if (records) {
			// Match results back to inputs
			for (const input of validInputs) {
				const sanitized = validateTableInfo(input).sanitized!;
				const match = records.find((r) => r.name === sanitized || r.label === sanitized);
				results.set(input, match ? match.name : null);
			}
		}

		return results;
	} catch (error) {
		logger.error("Batch table resolution failed", {
			inputs: validInputs,
			error: error instanceof Error ? error.message : String(error)
		});

		// Set all remaining inputs to null
		for (const input of validInputs) {
			if (!results.has(input)) {
				results.set(input, null);
			}
		}

		return results;
	}
}
