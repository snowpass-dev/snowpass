/**
 * Get Template Status Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { getTemplateStatus } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

export const getTemplateStatusTool: Tool = {
	name: "get_template_status",
	description: "Check the status of app creation template execution in ServiceNow",
	inputSchema: {
		type: "object",
		properties: {
			templateInstanceId: {
				type: "string",
				description: "The sys_id of the template instance to check status for"
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["templateInstanceId"]
	}
};

export async function handleGetTemplateStatus(args: {
	templateInstanceId: string;
	instanceUrl?: string;
}) {
	const { templateInstanceId, instanceUrl } = args;
	logger.info("Getting template status", { templateInstanceId });

	try {
		const result = await getTemplateStatus(templateInstanceId, false, instanceUrl);

		const statusData =
			typeof result === "object" && "result" in result ? result.result : result;

		const outputs: Record<string, any> = {};
		if (statusData.outputs && Array.isArray(statusData.outputs)) {
			statusData.outputs.forEach((output: { name: string; value: any }) => {
				outputs[output.name] = output.value;
			});
		}

		return createToolResponse({
			success: true,
			status: statusData.status,
			outputs: outputs
		});
	} catch (error) {
		logger.error("Failed to get template status", { templateInstanceId, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const getTemplateStatusEntry = defineTool({
	definition: getTemplateStatusTool,
	handle: handleGetTemplateStatus,
	telemetry: { kind: "fixed", key: "app" }
});
