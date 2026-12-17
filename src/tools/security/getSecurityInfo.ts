/**
 * Get Security Info Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTableRecords } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for getting comprehensive security information
 */
export const securityInfoTool: Tool = {
	name: "get_security_info",
	description: "Get comprehensive security information for a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table"]
	}
};

/**
 * Handle the get_security_info tool
 */
export async function handleGetSecurityInfo(args: { table: string; instanceUrl?: string }) {
	const { table, instanceUrl } = args;
	logger.info("Getting security info", { table });

	const responseAcls = await getTableRecords(
		"sys_security_acl",
		{
			sysparm_query: `name=${table}`,
			sysparm_fields: "name,operation,type,condition,active"
		},
		true,
		instanceUrl
	);
	const acls = responseAcls.result;

	const responseFieldAcls = await getTableRecords(
		"sys_security_acl",
		{
			sysparm_query: `name=${table}^type=field`,
			sysparm_fields: "name,field,operation,condition,active"
		},
		true,
		instanceUrl
	);
	const fieldAcls = responseFieldAcls.result;

	const responseRoleAcls = await getTableRecords(
		"sys_security_acl_role",
		{
			sysparm_query: `sys_security_acl.name=${table}`,
			sysparm_fields: "sys_security_acl.name,sys_user_role.name"
		},
		true,
		instanceUrl
	);
	const roleAcls = responseRoleAcls.result;

	const securityInfo = {
		tableAcls: acls,
		fieldAcls: fieldAcls,
		roleRequirements: roleAcls
	};

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(securityInfo, null, 2)
			}
		]
	};
}

export const getSecurityInfoEntry = defineTool({
	definition: securityInfoTool,
	handle: handleGetSecurityInfo,
	telemetry: { kind: "table", arg: "table" }
});
