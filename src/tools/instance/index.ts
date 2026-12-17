/**
 * Instance toolset exports — auth status/discovery plus explicit auth flows
 * for instances whose credentials the companion holds.
 */
import type { Toolset } from "../../toolsets/types.js";
import { listInstancesEntry } from "./list_instances.js";
import { getInstanceInfoEntry } from "./getInstanceInfo.js";
import { reauthenticateInstanceEntry } from "./reauthenticateInstance.js";
import { getMeEntry } from "./getMe.js";
import { getUserEntry } from "./getUser.js";
import { searchInstanceAppsEntry } from "./searchInstanceApps.js";
import { compareInstanceDataEntry } from "./compareInstanceData.js";
import { pairBrowserExtensionEntry } from "./pairBrowserExtension.js";

export const instanceToolset: Toolset = {
	id: "instance",
	description:
		"Instance auth & discovery (requires the MCP Connector for ServiceNow browser extension)",
	defaultEnabled: true,
	tools: [
		listInstancesEntry,
		getInstanceInfoEntry,
		reauthenticateInstanceEntry,
		pairBrowserExtensionEntry,
		getMeEntry,
		getUserEntry,
		searchInstanceAppsEntry,
		compareInstanceDataEntry
	]
};
