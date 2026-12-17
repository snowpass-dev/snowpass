/**
 * Application toolset
 */
import type { Toolset } from "../../toolsets/types.js";
import { createApplicationEntry } from "./createApplication.js";
import { getTemplateStatusEntry } from "./getTemplateStatus.js";
import { appCreatorTableOperationsEntry } from "./appCreatorTableOperations.js";

export const applicationToolset: Toolset = {
	id: "application",
	description: "App creation and template operations",
	defaultEnabled: true,
	tools: [createApplicationEntry, getTemplateStatusEntry, appCreatorTableOperationsEntry]
};
