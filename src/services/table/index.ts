/**
 * ServiceNow Table API - Index file
 * Exports all table API methods
 */

// GET operations
export { getTableRecords, getTableRecord, getTableRecordCount } from "./tableGet.js";

export { getTableMetadata } from "./tableMetadata.js";

export type { MandatoryField } from "./mandatoryFields.js";
export {
	getMandatoryFields,
	getDictionaryMandatoryFields,
	getDataPolicyMandatoryFields
} from "./mandatoryFields.js";

// POST operations
export { createTableRecord, createTableRecords } from "./tablePost.js";

// PATCH operations
export { updateTableRecord, updateTableRecords } from "./tablePatch.js";

// PUT operations
export { replaceTableRecord, replaceTableRecords } from "./tablePut.js";

// DELETE operations
export { deleteTableRecord, deleteTableRecords } from "./tableDelete.js";
