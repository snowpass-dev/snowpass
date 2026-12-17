/**
 * Shared file-extension → MIME type inference map.
 *
 * Used by attachment upload tools to guess a sensible Content-Type when the
 * caller doesn't provide one explicitly.
 */
import { extname } from "path";

export const EXTENSION_MIME_TYPES: Record<string, string> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".gif": "image/gif",
	".pdf": "application/pdf",
	".doc": "application/msword",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".xls": "application/vnd.ms-excel",
	".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	".txt": "text/plain",
	".csv": "text/csv",
	".json": "application/json",
	".xml": "application/xml",
	".zip": "application/zip"
};

/**
 * Infer a MIME type from a file path's extension.
 *
 * @param filePath - Path whose extension to inspect
 * @returns The inferred MIME type, or undefined if unknown
 */
export function inferMimeTypeFromPath(filePath: string): string | undefined {
	const ext = extname(filePath).toLowerCase();
	return EXTENSION_MIME_TYPES[ext];
}
