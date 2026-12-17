/**
 * Delete Table Record Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { deleteTableRecord, deleteTableRecords, getTableRecord } from "../../services/index.js";
import { logger } from "@utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { capPreviewRecord } from "@utils/preview.js";
import { resolveScope } from "@utils/scopeResolver.js";
import { instanceUrlProperty } from "../instanceUrlSchema.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for deleting a table record
 */
export const deleteTableRecordTool: Tool = {
	name: "delete_table_record",
	description:
		"Delete a record from a ServiceNow table. Afterwards Snowpass reads the record back, because a business rule can abort a delete while the API still reports success.",
	inputSchema: {
		type: "object",
		properties: {
			table: { type: "string", description: "ServiceNow table name" },
			sys_id: { type: "string", description: "Record sys_id" },
			scope: {
				type: "string",
				description:
					"Application scope to make the write in (sys_id, scope name like x_acme_app, or app name). Send it when changing records of a scoped app; without it the write runs in the session's current scope."
			},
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
	scope?: string;
	instanceUrl?: string;
}) {
	const { table, sys_id, dry_run, scope, instanceUrl } = args;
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

		let scopeParams: Record<string, string> = {};
		if (scope) {
			const found = await resolveScope(scope, instanceUrl);
			if (!found) {
				return createToolResponse(
					null,
					`Scope "${scope}" was not found on the instance. Nothing was deleted.`
				);
			}
			scopeParams = { sysparm_transaction_scope: found.sysId };
		}

		try {
			await deleteTableRecord(table, sys_id, false, instanceUrl, scopeParams);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (/\b404\b/.test(message)) {
				return createToolResponse(
					null,
					`Nothing was deleted: ${table} has no record ${sys_id} that you can see. It may already be gone, or ACLs or domain separation may hide it. (${message})`
				);
			}
			throw error;
		}

		// A before-delete business rule can abort the delete while the API
		// still answers with success; read it back to be sure.
		const stillThere = await getTableRecord(
			table,
			sys_id,
			{ sysparm_fields: "sys_id" },
			false,
			instanceUrl
		).then(
			(record) => Boolean(record && (record as { sys_id?: string }).sys_id),
			() => false
		);
		if (stillThere) {
			return createToolResponse(
				null,
				`The delete returned success, but ${table} record ${sys_id} still exists. A business rule or cascade rule probably aborted it; check the system log.`
			);
		}
		return createToolResponse({
			success: true,
			verified: true,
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
