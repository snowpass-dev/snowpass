/**
 * ServiceNow Template API - GET operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Interface for template status response
 */
export interface TemplateStatusResponse {
	result: {
		status: string; // 'COMPLETE', 'RUNNING', or 'FAILURE'
		outputs: Array<{
			name: string;
			value: any; // Can be string, number, boolean, array, or object
		}>;
		[key: string]: any;
	};
}

/**
 * Get the status of a template execution
 *
 * @param templateInstanceId - The sys_id of the template instance to check
 * @param returnHeaders - Whether to return response headers
 * @returns The template status information
 */
export async function getTemplateStatus(
	templateInstanceId: string,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/templates/status`, baseUrl);
			url.searchParams.append("template_instance_id", templateInstanceId);
			return request(url.toString(), {
				method: "GET",
				headers: {
					Accept: "application/json",
					...authHeaders
				}
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		const responseData = (await response.body.json()) as TemplateStatusResponse;

		// Return the appropriate structure based on whether headers are requested
		if (returnHeaders) {
			return {
				result: responseData.result,
				headers: response.headers
			};
		} else {
			return responseData.result;
		}
	} catch (error) {
		logger.error("ServiceNow Template Status API request failed", {
			templateInstanceId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
