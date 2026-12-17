/**
 * Create Table ACL Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { createTableRecord } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

interface CreateTableAclArgs {
	table: string;
	operation: string;
	type: string;
	decision_type?: string;
	security_attribute?: string;
	admin_overrides?: boolean;
	field?: string;
	condition?: string;
	script?: string;
	active?: boolean;
	instanceUrl?: string;
}

/**
 * Tool definition for creating a table ACL
 */
export const createTableAclTool: Tool = {
	name: "create_table_acl",
	description: "Create an Access Control List (ACL) entry for a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: {
				type: "string",
				description: "The name of the ServiceNow table the ACL applies to"
			},
			operation: {
				type: "string",
				description:
					"The operation this ACL controls (e.g. read, write, create, delete, report_view)"
			},
			type: {
				type: "string",
				description: "The ACL type (e.g. record or field)"
			},
			decision_type: {
				type: "string",
				description: "Decision type for the ACL (e.g. allow, deny)"
			},
			security_attribute: {
				type: "string",
				description:
					"Security attribute to associate with this ACL (sys_id or display value of security_attribute record)"
			},
			admin_overrides: {
				type: "boolean",
				default: true,
				description: "Whether admin overrides are allowed for this ACL"
			},
			field: {
				type: "string",
				description: "Field name for field-level ACLs (required when type is 'field')"
			},
			condition: {
				type: "string",
				description: "Encoded query condition for the ACL"
			},
			script: {
				type: "string",
				description: "Optional ACL script to evaluate"
			},
			active: {
				type: "boolean",
				default: true,
				description: "Whether the ACL is active"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "operation", "type"]
	}
};

/**
 * Handle the create_table_acl tool
 */
export async function handleCreateTableAcl(args: CreateTableAclArgs) {
	const {
		table,
		operation,
		type,
		decision_type,
		security_attribute,
		admin_overrides,
		field,
		condition,
		script,
		active = true,
		instanceUrl
	} = args;
	logger.info("Creating table ACL", {
		table,
		operation,
		type,
		decision_type,
		security_attribute,
		admin_overrides,
		field,
		hasScript: !!script
	});

	try {
		const aclData: Record<string, any> = {
			name: table,
			operation,
			type,
			active: active ? "true" : "false"
		};

		if (decision_type) {
			aclData.decision_type = decision_type;
		}

		if (security_attribute) {
			aclData.security_attribute = security_attribute;
		}

		if (admin_overrides !== undefined) {
			aclData.admin_overrides = admin_overrides ? "true" : "false";
		}

		if (field && type === "field") {
			aclData.field = field;
		}

		if (condition) {
			aclData.condition = condition;
		}

		if (script) {
			aclData.script = script;
		}

		const result = await createTableRecord(
			"sys_security_acl",
			aclData,
			undefined,
			false,
			instanceUrl
		);

		return createToolResponse({
			success: true,
			acl: result
		});
	} catch (error) {
		logger.error("Failed to create table ACL", { table, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const createTableAclEntry = defineTool({
	definition: createTableAclTool,
	handle: handleCreateTableAcl,
	telemetry: { kind: "table", arg: "table" },
	mutates: true,
	writeGuard: "metadata"
});
