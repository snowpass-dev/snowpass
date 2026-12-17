import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendAudit, auditLogPath, hashPayload, type AuditEntry } from "./audit.js";

const KEYS = ["SNC_AUDIT_ENABLED", "SNC_AUDIT_LOG"] as const;
const original = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

function setEnv(values: Partial<Record<(typeof KEYS)[number], string>>) {
	for (const key of KEYS) {
		delete process.env[key];
	}
	for (const [key, value] of Object.entries(values)) {
		process.env[key] = value as string;
	}
}

const entry: AuditEntry = {
	ts: "2026-01-02T03:04:05.000Z",
	tool: "update_table_record",
	instance: "https://dev.service-now.com",
	table: "incident",
	sysId: "abc123",
	fields: ["short_description", "state"],
	payloadHash: "deadbeef",
	dryRun: true,
	result: "ok"
};

describe("audit log", () => {
	let dir: string;
	let logPath: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "audit-test-"));
		logPath = join(dir, "audit", "audit.jsonl");
		setEnv({ SNC_AUDIT_LOG: logPath });
	});

	afterEach(async () => {
		for (const key of KEYS) {
			const value = original[key];
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
		await rm(dir, { recursive: true, force: true });
	});

	it("appends exactly one JSON line per call, with the entry's fields", async () => {
		await appendAudit(entry);
		await appendAudit({ ...entry, ts: "2026-01-02T03:04:06.000Z" });

		const lines = (await readFile(logPath, "utf8")).trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		expect(JSON.parse(lines[0])).toEqual(entry);
		expect(JSON.parse(lines[1]).ts).toBe("2026-01-02T03:04:06.000Z");
	});

	it("creates the log directory with owner-only permissions", async () => {
		await appendAudit(entry);

		// Windows has no POSIX permission bits to check.
		if (process.platform === "win32") return;
		const mode = (await stat(logPath)).mode & 0o777;
		expect(mode).toBe(0o600);
	});

	it("records field names but never field values", async () => {
		await appendAudit({
			...entry,
			fields: ["password"],
			payloadHash: hashPayload({ password: "hunter2" })
		});

		const line = await readFile(logPath, "utf8");
		expect(line).toContain("payloadHash");
		expect(line).toContain("password");
		expect(line).not.toContain("hunter2");
	});

	it("writes nothing when auditing is disabled", async () => {
		setEnv({ SNC_AUDIT_ENABLED: "false", SNC_AUDIT_LOG: logPath });

		await appendAudit(entry);

		await expect(readFile(logPath, "utf8")).rejects.toThrow();
	});

	it("swallows a write failure instead of failing the tool call", async () => {
		const blocker = join(dir, "blocker");
		await writeFile(blocker, "not a directory");
		setEnv({ SNC_AUDIT_LOG: join(blocker, "audit.jsonl") });

		await expect(appendAudit(entry)).resolves.toBeUndefined();
	});

	it("defaults the log path under the state directory", () => {
		setEnv({});

		expect(auditLogPath()).toMatch(/servicenow-mcp[/\\]audit[/\\]audit\.jsonl$/);
	});

	it("honours SNC_AUDIT_LOG for the log path", () => {
		expect(auditLogPath()).toBe(logPath);
	});
});

describe("hashPayload", () => {
	it("returns a stable sha256 hex digest", () => {
		const first = hashPayload({ a: 1, b: "x" });
		const second = hashPayload({ a: 1, b: "x" });

		expect(first).toBe(second);
		expect(first).toMatch(/^[0-9a-f]{64}$/);
	});

	it("distinguishes different payloads", () => {
		expect(hashPayload({ a: 1 })).not.toBe(hashPayload({ a: 2 }));
	});

	it("returns undefined when there is no payload", () => {
		expect(hashPayload(undefined)).toBeUndefined();
	});
});
