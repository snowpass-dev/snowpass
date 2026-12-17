/**
 * Table Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { getTableMetadataEntry } from "./getTableMetadata.js";
import { getTableStructureFromDataEntry } from "./getTableStructure.js";
import { getTableFieldsEntry } from "./getTableFields.js";
import { getTableDataEntry } from "./getTableData.js";
import { getTableRecordEntry } from "./getTableRecord.js";
import { getTableRecordCountEntry } from "./getTableRecordCount.js";
import { createTableRecordEntry } from "./createTableRecord.js";
import { updateTableRecordEntry } from "./updateTableRecord.js";
import { createTableEntry } from "./createTable.js";
import { createFieldEntry } from "./createField.js";
import { getMandatoryFieldsEntry } from "./getMandatoryFields.js";
import { validateQueryEntry } from "./validateQuery.js";
import { deleteTableRecordEntry, deleteTableRecordsEntry } from "./deleteTableRecord.js";

export const tableToolset: Toolset = {
	id: "table",
	description: "Table CRUD operations and metadata",
	defaultEnabled: true,
	tools: [
		getTableMetadataEntry,
		getTableStructureFromDataEntry,
		getTableFieldsEntry,
		getTableDataEntry,
		getTableRecordEntry,
		getTableRecordCountEntry,
		createTableRecordEntry,
		updateTableRecordEntry,
		createTableEntry,
		createFieldEntry,
		getMandatoryFieldsEntry,
		validateQueryEntry,
		deleteTableRecordEntry,
		deleteTableRecordsEntry
	]
};
