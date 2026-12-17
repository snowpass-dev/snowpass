/**
 * Tool utility functions
 */
import { logger } from "@utils/logger.js";
import { convert } from "html-to-text";

/**
 * Common error handler for ServiceNow API requests
 * @param error - Error object
 * @param entityType - Type of entity (e.g., 'story', 'defect', 'epic', 'scrum task')
 * @param instance - ServiceNow instance name
 * @param context - Additional context for logging
 * @returns Error response object
 */
export function handleServiceNowError(
	error: unknown,
	entityType: string,
	instance: string,
	context: Record<string, any> = {}
) {
	const errorMessage = error instanceof Error ? error.message : String(error);
	logger.error(`Failed to get ${entityType} from ${instance}`, {
		...context,
		error: errorMessage
	});

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(
					{
						success: false,
						error: errorMessage,
						message: `Failed to retrieve ${entityType} from ${instance} instance`
					},
					null,
					2
				)
			}
		],
		isError: true
	};
}

/**
 * Helper function to create standardized tool responses
 */
export function createToolResponse(data: any, error?: string) {
	if (error) {
		return {
			content: [
				{
					type: "text",
					text: `Error: ${error}`
				}
			],
			isError: true
		};
	}

	// Ensure data is properly formatted
	const formattedData = typeof data === "object" ? JSON.stringify(data) : String(data);

	return {
		content: [
			{
				type: "text",
				text: formattedData
			}
		]
	};
}

/**
 * Helper function to resolve HTML content to text
 *
 * @param data - Object containing HTML content
 * @returns Object with HTML content converted to text
 */
export function resolveHtmlData(data: any): any {
	// Rich text fields
	const richTextFields = [
		"acceptance_criteria",
		"u_acceptance_criteria",
		"u_engineering_details",
		"engineering_details",
		"short_description",
		"description"
	];

	// Return early if data is null or undefined
	if (data === null || data === undefined || data === "") {
		logger.warn("resolveHtmlData called with null or undefined data");
		return data;
	}

	// Arrays: resolve each record individually. Spreading an array ({...data})
	// would produce a {0: ..., 1: ...} object and lose every record downstream.
	if (Array.isArray(data)) {
		return data.map((item) => resolveHtmlData(item));
	}

	let resolvedData = { ...data };
	logger.debug("Processing HTML data", { dataKeys: Object.keys(data) });

	// Safely check if properties exist before converting
	for (const field of richTextFields) {
		if (data && typeof data === "object" && field in data && data[field]) {
			resolvedData[field] = convert(data[field], {
				wordwrap: false,
				preserveNewlines: true
			});
		}
	}

	return resolvedData;
}
