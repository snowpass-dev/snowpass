/**
 * Debugging Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { getSystemLogsEntry } from "./getSystemLogs.js";
import { getTransactionLogsEntry } from "./getTransactionLogs.js";
import { getEccQueueEntry } from "./getEccQueue.js";
import { getEmailLogEntry } from "./getEmailLog.js";
import { getScheduledJobsEntry } from "./getScheduledJobs.js";

export const debuggingToolset: Toolset = {
	id: "debugging",
	description:
		"Read system logs, transaction metrics, ECC queue, email log and scheduled jobs for instance debugging",
	defaultEnabled: true,
	tools: [
		getSystemLogsEntry,
		getTransactionLogsEntry,
		getEccQueueEntry,
		getEmailLogEntry,
		getScheduledJobsEntry
	]
};
