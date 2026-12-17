/**
 * Telemetry context key — the low-cardinality `context_key` a tool invocation
 * is grouped under, derived from the tool's telemetry declaration and the
 * call's arguments.
 */
import type { ToolTelemetry } from "../toolsets/types.js";

// ServiceNow table names are lowercase with underscores, max 80 chars
const CONTEXT_KEY_RE = /^[a-z][a-z0-9_]{0,79}$/;

function sanitizeContextKey(value: unknown): string {
	if (typeof value !== "string") return "_";
	const trimmed = value.trim().toLowerCase();
	return CONTEXT_KEY_RE.test(trimmed) ? trimmed : "_";
}

export function contextKeyFor(
	telemetry: ToolTelemetry,
	args: Record<string, unknown> | undefined
): string {
	switch (telemetry.kind) {
		case "fixed":
			return telemetry.key;
		case "table":
			return sanitizeContextKey(args?.[telemetry.arg]);
		case "none":
			return "_";
	}
}
