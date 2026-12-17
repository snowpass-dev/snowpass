/**
 * Update Set Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { getCurrentUpdateSetEntry } from "./getCurrentUpdateSet.js";
import { listUpdateSetsEntry } from "./listUpdateSets.js";
import { createUpdateSetEntry } from "./createUpdateSet.js";
import { switchUpdateSetEntry } from "./switchUpdateSet.js";
import { completeUpdateSetEntry } from "./completeUpdateSet.js";
import { previewUpdateSetEntry } from "./previewUpdateSet.js";

export const updateSetToolset: Toolset = {
	id: "update_set",
	description: "Update set selection, creation, completion and preview",
	defaultEnabled: true,
	tools: [
		getCurrentUpdateSetEntry,
		listUpdateSetsEntry,
		createUpdateSetEntry,
		switchUpdateSetEntry,
		completeUpdateSetEntry,
		previewUpdateSetEntry
	]
};
