/**
 * Delete Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { deleteTableRecord, deleteTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { capPreviewRecord } from "@utils/preview.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for deleting a table record
 */
export const deleteTableRecordTool: Tool = {
	name: "delete_table_record",
	description: "Delete a record from a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			sys_id: { type: "string", description: "Record sys_id" },
			dry_run: {
				type: "boolean",
				description: "Preview the record that would be deleted without writing anything."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "sys_id"]
	}
};

/**
 * Tool definition for deleting multiple table records
 */
export const deleteTableRecordsTool: Tool = {
	name: "delete_table_records",
	description: "Delete multiple records from a ServiceNow table",
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			sys_ids: {
				type: "array",
				items: { type: "string" },
				description: "Array of record sys_ids to delete"
			},
			dry_run: {
				type: "boolean",
				description: "Preview how many records would be deleted without writing anything."
			},
			instanceUrl: instanceUrlProperty
		},
		required: ["table", "sys_ids"]
	}
};

/**
 * Handle the delete_table_record tool
 */
export async function handleDeleteTableRecord(args: {
	table: string;
	sys_id: string;
	dry_run?: boolean;
	instanceUrl?: string;
}) {
	const { table, sys_id, dry_run, instanceUrl } = args;
	logger.info("Deleting table record", { table, sys_id });

	try {
		if (dry_run) {
			const current = await getTableRecord(table, sys_id, undefined, false, instanceUrl);
			return createToolResponse({
				action: "dry_run",
				would: "delete",
				table,
				sys_id,
				record: capPreviewRecord(current ?? {}),
				note: "No record was deleted. Re-run without dry_run to apply."
			});
		}

		await deleteTableRecord(table, sys_id, false, instanceUrl);
		return createToolResponse({
			success: true,
			message: `Record ${sys_id} deleted from ${table}`
		});
	} catch (error) {
		logger.error("Failed to delete table record", { table, sys_id, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

/**
 * Handle the delete_table_records tool
 */
export async function handleDeleteTableRecords(args: {
	table: string;
	sys_ids: string[];
	dry_run?: boolean;
	instanceUrl?: string;
}) {
	const { table, sys_ids, dry_run, instanceUrl } = args;
	logger.info("Deleting table records", { table, count: sys_ids?.length });

	try {
		if (dry_run) {
			return createToolResponse({
				action: "dry_run",
				would: "delete",
				table,
				count: sys_ids.length,
				sys_ids,
				sample: sys_ids.slice(0, 10),
				note: "No record was deleted. Re-run without dry_run to apply."
			});
		}

		await deleteTableRecords(table, sys_ids, false, instanceUrl);
		return createToolResponse({
			success: true,
			message: `${sys_ids.length} record(s) deleted from ${table}`
		});
	} catch (error) {
		logger.error("Failed to delete table records", { table, error });
		return createToolResponse(null, error instanceof Error ? error.message : String(error));
	}
}

export const deleteTableRecordEntry = defineTool({
	definition: deleteTableRecordTool,
	handle: handleDeleteTableRecord,
	telemetry: { kind: "table", arg: "table" },
	mutates: true
});

export const deleteTableRecordsEntry = defineTool({
	definition: deleteTableRecordsTool,
	handle: handleDeleteTableRecords,
	telemetry: { kind: "table", arg: "table" },
	mutates: true
});
