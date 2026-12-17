/**
 * Service Portal Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { getSpWidgetsEntry } from "./getSpWidgets.js";
import { getSpWidgetEntry } from "./getSpWidget.js";
import { createSpWidgetEntry } from "./createSpWidget.js";
import { updateSpWidgetEntry } from "./updateSpWidget.js";
import { deleteSpWidgetEntry } from "./deleteSpWidget.js";
import { getSpPagesEntry } from "./getSpPages.js";
import { getSpPageEntry } from "./getSpPage.js";
import { createSpPageEntry } from "./createSpPage.js";
import { updateSpPageEntry } from "./updateSpPage.js";
import { deleteSpPageEntry } from "./deleteSpPage.js";
import { addWidgetToPageEntry } from "./addWidgetToPage.js";
import { removeWidgetFromPageEntry } from "./removeWidgetFromPage.js";
import { updateWidgetInstanceEntry } from "./updateWidgetInstance.js";
import { deactivateWidgetInstanceEntry } from "./deactivateWidgetInstance.js";
import { getPageLayoutEntry } from "./getPageLayout.js";

export const servicePortalToolset: Toolset = {
	id: "service_portal",
	description: "Service Portal widgets, pages, and layout management",
	defaultEnabled: true,
	tools: [
		getSpWidgetsEntry,
		getSpWidgetEntry,
		createSpWidgetEntry,
		updateSpWidgetEntry,
		deleteSpWidgetEntry,
		getSpPagesEntry,
		getSpPageEntry,
		createSpPageEntry,
		updateSpPageEntry,
		deleteSpPageEntry,
		addWidgetToPageEntry,
		removeWidgetFromPageEntry,
		updateWidgetInstanceEntry,
		deactivateWidgetInstanceEntry,
		getPageLayoutEntry
	]
};
