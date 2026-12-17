/**
 * Field Type Resolver
 * Maps user-friendly type names to ServiceNow sys_glide_object internal names
 * and provides validation for type-specific requirements.
 */
import { logger } from "./logger.js";

/**
 * Map of user-friendly type aliases to ServiceNow internal type names.
 * If a user input doesn't match any alias, it's passed through as-is
 * to support all ~100 sys_glide_object types directly.
 */
const TYPE_ALIAS_MAP: Record<string, string> = {
	// String types
	string: "string",
	text: "string",

	// Numeric types
	integer: "integer",
	int: "integer",
	number: "integer",
	float: "float",
	decimal: "decimal",

	// Boolean
	boolean: "boolean",
	bool: "boolean",

	// Reference
	reference: "reference",

	// Choice
	choice: "choice",

	// Date/time types
	date: "glide_date",
	datetime: "glide_date_time",
	timestamp: "glide_date_time",

	// Rich text
	html: "html",

	// Journal types
	journal: "journal_input",
	journal_input: "journal_input",
	journal_list: "journal_list",

	// Script
	script: "script",

	// URL / contact types
	url: "url",
	email: "email",
	phone: "ph_number",
	phone_number: "ph_number",

	// Currency
	currency: "currency",

	// Password types
	password: "password",
	password2: "password2",

	// Network
	ip_address: "ip_addr",

	// Time-related
	timer: "timer",
	due_date: "due_date",
	duration: "glide_duration",

	// Miscellaneous
	color: "color",
	conditions: "conditions",
	translated: "translated",
	translated_html: "translated_html",
	compressed: "compressed",
	geo_point: "geo_point"
};

/**
 * Default max_length values for specific field types
 */
const DEFAULT_MAX_LENGTHS: Record<string, number> = {
	string: 40,
	email: 100,
	url: 1024,
	ph_number: 40
};

/**
 * Resolves a user-provided type name to a ServiceNow internal type name.
 * If the input matches an alias, the mapped value is returned.
 * Otherwise, the input is returned as-is (pass-through for direct sys_glide_object names).
 *
 * @param userType - User-provided type name (case-insensitive)
 * @returns Resolved ServiceNow internal type name
 */
export function resolveFieldType(userType: string): string {
	const normalized = userType.trim().toLowerCase();
	const resolved = TYPE_ALIAS_MAP[normalized] ?? normalized;

	if (TYPE_ALIAS_MAP[normalized]) {
		logger.debug("Field type alias resolved", { input: userType, resolved });
	} else {
		logger.debug("Field type passed through as-is (no alias match)", { input: userType });
	}

	return resolved;
}

/**
 * Validates a field definition based on its resolved type.
 *
 * @param resolvedType - The resolved ServiceNow internal type name
 * @param fieldDef - The field definition parameters
 * @returns Object with isValid flag and optional error message
 */
export function validateFieldDefinition(
	resolvedType: string,
	fieldDef: { reference?: string; [key: string]: any }
): { isValid: boolean; error?: string } {
	// Reference type requires a reference table
	if (resolvedType === "reference" && !fieldDef.reference) {
		return {
			isValid: false,
			error: "Field type 'reference' requires a 'reference' parameter specifying the target table"
		};
	}

	return { isValid: true };
}

/**
 * Returns the default max_length for a given resolved type.
 * Returns undefined if no default is defined for the type.
 *
 * @param resolvedType - The resolved ServiceNow internal type name
 * @returns Default max_length or undefined
 */
export function getDefaultMaxLength(resolvedType: string): number | undefined {
	return DEFAULT_MAX_LENGTHS[resolvedType];
}

/**
 * Valid ServiceNow name pattern: must start with a letter or underscore,
 * followed by lowercase alphanumeric characters or underscores.
 */
const VALID_NAME_PATTERN = /^[a-z_][a-z0-9_]*$/;

/**
 * Validates a ServiceNow table name.
 *
 * @param name - The table name to validate
 * @returns Object with isValid flag and optional error message
 */
export function validateTableName(name: string): { isValid: boolean; error?: string } {
	if (!name || name.trim().length === 0) {
		return { isValid: false, error: "Table name cannot be empty" };
	}

	if (name.length > 80) {
		return {
			isValid: false,
			error: `Table name exceeds maximum length of 80 characters (got ${name.length})`
		};
	}

	if (!VALID_NAME_PATTERN.test(name)) {
		return {
			isValid: false,
			error: `Table name '${name}' is invalid. Must be lowercase alphanumeric and underscores only, starting with a letter or underscore`
		};
	}

	return { isValid: true };
}

/**
 * Validates a ServiceNow field (column) name.
 *
 * @param name - The field name to validate
 * @returns Object with isValid flag and optional error message
 */
export function validateFieldName(name: string): { isValid: boolean; error?: string } {
	if (!name || name.trim().length === 0) {
		return { isValid: false, error: "Field name cannot be empty" };
	}

	if (name.length > 80) {
		return {
			isValid: false,
			error: `Field name exceeds maximum length of 80 characters (got ${name.length})`
		};
	}

	if (!VALID_NAME_PATTERN.test(name)) {
		return {
			isValid: false,
			error: `Field name '${name}' is invalid. Must be lowercase alphanumeric and underscores only, starting with a letter or underscore`
		};
	}

	return { isValid: true };
}
