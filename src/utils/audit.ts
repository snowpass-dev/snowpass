/**
 * Append-only audit trail for mutating tool calls.
 *
 * One JSON object per line, so the log can be tailed, shipped or replayed
 * without loading it whole. Payload values are never written: only a hash and
 * the field names, which keeps credentials out of a file that outlives the
 * process.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getStateDir } from "./xdgPaths.js";
import { logger } from "./logger.js";

export interface AuditEntry {
	ts: string;
	tool: string;
	instance?: string;
	table?: string;
	sysId?: string;
	fields?: string[];
	payloadHash?: string;
	dryRun?: boolean;
	result: "ok" | "error" | "blocked";
	reason?: string;
}

export function auditLogPath(): string {
	return process.env.SNOWPASS_AUDIT_LOG ?? join(getStateDir("snowpass"), "audit", "audit.jsonl");
}

export function hashPayload(payload: unknown): string | undefined {
	if (payload === undefined) return undefined;
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export async function appendAudit(entry: AuditEntry): Promise<void> {
	if (process.env.SNOWPASS_AUDIT_ENABLED === "false") return;
	const path = auditLogPath();
	try {
		await mkdir(dirname(path), { recursive: true });
		await appendFile(path, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
	} catch (error) {
		// Auditing is observability, not correctness: a full disk must not turn a
		// successful write into a failed one.
		logger.error("Failed to append audit entry", { error: String(error), path });
	}
}
