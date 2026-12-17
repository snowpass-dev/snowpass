/**
 * Create Application Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createApplication, ApplicationRole } from "../../services/template/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

// Default template system ID
const DEFAULT_TEMPLATE_SYS_ID = "5b4039a277a3311000381995ba5a99c4";

// Default roles for the application
const DEFAULT_ROLES: ApplicationRole[] = [
	{
		name: "admin",
		description: "Admin role for the application"
	},
	{
		name: "user",
		description: "User role for the application"
	}
];

/**
 * Tool definition for creating an application
 */
export const createApplicationTool: Tool = {
	name: "create_application",
	description: "Create a scaffolded application using the ServiceNow Template API",
	inputSchema: {
		type: "object",
		properties: {
			applicationName: {
				type: "string",
				description: "Name of the application to create"
			},
			templateSysId: {
				type: "string",
				description:
					"Template sys ID (optional, defaults to standard application template)",
				nullable: true
			},
			roles: {
				type: "array",
				description: "Application roles (optional, defaults to admin and user roles)",
				items: {
					type: "object",
					properties: {
						name: { type: "string", description: "Role name" },
						description: { type: "string", description: "Role description" }
					},
					required: ["name", "description"]
				},
				nullable: true
			},
			scope: {
				type: "string",
				description: 'Application scope (optional, defaults to "scoped")',
				enum: ["scoped", "global"],
				nullable: true
			},
			shortDescription: {
				type: "string",
				description: "Short description of the application (optional)",
				nullable: true
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["applicationName"]
	}
};

/**
 * Handle the create_application tool
 */
export async function handleCreateApplication(args: {
	applicationName: string;
	templateSysId?: string | null;
	roles?: ApplicationRole[] | null;
	scope?: "scoped" | "global" | null;
	shortDescription?: string | null;
	instanceUrl?: string;
}) {
	// Extract values with defaults for undefined
	const {
		applicationName: rawAppName,
		templateSysId: rawTemplateSysId,
		roles: rawRoles,
		scope: rawScope,
		shortDescription: rawShortDescription,
		instanceUrl
	} = args;

	// Apply defaults for both null and undefined values
	const applicationName = rawAppName || "Default Application Name";
	const templateSysId = rawTemplateSysId ?? DEFAULT_TEMPLATE_SYS_ID;
	const roles = rawRoles ?? DEFAULT_ROLES;
	const scope = rawScope ?? "scoped";
	const shortDescription =
		rawShortDescription ??
		`Custom Application - ${applicationName} - made using Snowpass`;

	logger.info("Creating application with processed parameters", {
		applicationName,
		templateSysId,
		scope,
		rolesCount: roles.length,
		hasShortDescription: shortDescription !== null
	});

	try {
		// Make the POST request to create the application
		const result = await createApplication(
			templateSysId,
			applicationName,
			roles,
			scope,
			shortDescription,
			false,
			instanceUrl
		);

		// response contains sys_id of sys_app_template_instance record for tracking the application creation status.
		return createToolResponse({
			success: true,
			tracker_id: result
		});
	} catch (error) {
		logger.error("Failed to create application", { applicationName, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createApplicationEntry = defineTool({
	definition: createApplicationTool,
	handle: handleCreateApplication,
	telemetry: { kind: "fixed", key: "app" },
	mutates: true,
	writeGuard: "none"
});
