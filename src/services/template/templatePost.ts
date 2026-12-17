/**
 * ServiceNow Template API - POST operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Interface for application role
 */
export interface ApplicationRole {
	name: string;
	description: string;
}

/**
 * Interface for application creation request
 */
export interface CreateApplicationRequest {
	template_sys_id: string;
	variables: {
		application_name: string;
		roles: ApplicationRole[];
		scope: "scoped" | "global";
		short_description: string;
	};
}

/**
 * Create an application using the Template API
 *
 * @param templateSysId - The template system ID
 * @param applicationName - The name of the application
 * @param roles - Array of application roles
 * @param scope - Application scope (scoped or global)
 * @param shortDescription - Short description of the application
 * @param returnHeaders - Whether to return response headers
 * @returns The API response data
 */
export async function createApplication(
	templateSysId: string,
	applicationName: string,
	roles: ApplicationRole[],
	scope: "scoped" | "global",
	shortDescription: string,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const requestBody: CreateApplicationRequest = {
			template_sys_id: templateSysId,
			variables: {
				application_name: applicationName,
				roles,
				scope,
				short_description: shortDescription
			}
		};

		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL("/api/now/templates", baseUrl);
			return request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					...authHeaders
				},
				body: JSON.stringify(requestBody)
			});
		});

		if (response.statusCode >= 400) {
			const errorBody = await response.body.json();
			throw new Error(
				`ServiceNow API error: ${response.statusCode} - ${JSON.stringify(errorBody)}`
			);
		}

		const responseData = (await response.body.json()) as any;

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
		logger.error("ServiceNow Template API request failed", {
			templateSysId,
			applicationName,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
