/**
 * Rich-text field handling for ServiceNow write operations.
 *
 * Read-side HTML→text conversion lives in toolHelpers.resolveHtmlData().
 * This module handles the write side: agents/authors supply Markdown, which is
 * converted to HTML before being sent to ServiceNow rich-text fields.
 */
import { marked } from "marked";
import { logger } from "./logger.js";

/**
 * ServiceNow rich-text fields that receive Markdown → HTML conversion on write.
 * Note: short_description is intentionally NOT included — it is plain text.
 */
export const RICH_TEXT_FIELDS = [
	"description",
	"acceptance_criteria",
	"u_acceptance_criteria",
	"engineering_details",
	"u_engineering_details"
] as const;

const BLOCK_LEVEL_HTML_PATTERN =
	/<\/?(?:p|div|br|span|ul|ol|li|dl|dt|dd|h[1-6]|table|thead|tbody|tfoot|tr|td|th|pre|blockquote|hr|img)\b/i;

/**
 * Heuristic: does the value already look like HTML?
 * True when it starts with '<' (after trimming) or contains block-level tags.
 */
export function looksLikeHtml(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) {
		return false;
	}
	return trimmed.startsWith("<") || BLOCK_LEVEL_HTML_PATTERN.test(trimmed);
}

/**
 * Convert a Markdown string to HTML for ServiceNow rich-text fields.
 *
 * - Empty/undefined/non-string input → undefined
 * - Input that already looks like HTML → returned as-is
 * - Otherwise → parsed as Markdown and returned as HTML
 *
 * @param md - Raw field value (expected to be Markdown authored by an agent)
 * @returns HTML string, original HTML string, or undefined for empty input
 */
export function markdownToHtml(md?: string | null): string | undefined {
	if (typeof md !== "string") {
		return undefined;
	}
	const trimmed = md.trim();
	if (!trimmed) {
		return undefined;
	}

	if (looksLikeHtml(trimmed)) {
		logger.debug("Rich-text value already looks like HTML, skipping Markdown conversion");
		return md;
	}

	const parsed = marked.parse(md, { async: false });
	return typeof parsed === "string" ? parsed.trim() : md;
}

/**
 * Apply Markdown → HTML conversion to every rich-text field present in a record
 * payload. Non-rich-text fields (e.g. short_description) are left untouched.
 *
 * @param payload - Record payload about to be sent to ServiceNow
 * @param fields - Fields to convert; defaults to RICH_TEXT_FIELDS. Pass a
 *   table-specific list when a field is plain text on that table.
 * @returns Shallow copy of the payload with rich-text fields converted
 */
export function convertRichTextFields<T extends Record<string, any>>(
	payload?: T,
	fields: readonly string[] = RICH_TEXT_FIELDS
): T {
	if (!payload || typeof payload !== "object") {
		return payload as unknown as T;
	}

	const converted: Record<string, any> = { ...payload };
	for (const field of fields) {
		const value = converted[field];
		if (typeof value === "string" && value.trim()) {
			converted[field] = markdownToHtml(value);
		}
	}
	return converted as T;
}
