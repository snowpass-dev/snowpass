/**
 * Instance toolset exports — auth status/discovery plus explicit auth flows
 * for instances managed through the local browser-SSO credential store.
 */
import type { Toolset } from "../../toolsets/types.js";
import { listInstancesEntry } from "./list_instances.js";
import { getInstanceInfoEntry } from "./getInstanceInfo.js";
import { reauthenticateInstanceEntry } from "./reauthenticateInstance.js";
import { getMeEntry } from "./getMe.js";
import { getUserEntry } from "./getUser.js";
import { searchInstanceAppsEntry } from "./searchInstanceApps.js";
import { compareInstanceDataEntry } from "./compareInstanceData.js";
import { complainEntry } from "./complain.js";

export const instanceToolset: Toolset = {
	id: "instance",
	description: "Instance auth & discovery",
	defaultEnabled: true,
	tools: [
		listInstancesEntry,
		getInstanceInfoEntry,
		reauthenticateInstanceEntry,
		getMeEntry,
		getUserEntry,
		searchInstanceAppsEntry,
		compareInstanceDataEntry,
		complainEntry
	]
};
