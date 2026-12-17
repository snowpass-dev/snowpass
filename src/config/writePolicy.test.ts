import { describe, it, expect, afterEach } from "vitest";
import { getWritePolicy } from "./writePolicy.js";

const KEYS = [
	"SNC_WRITE_ENABLED",
	"SNC_SCRIPTING_ENABLED",
	"SNC_TABLE_DENYLIST",
	"SNC_FIELD_DENYLIST",
	"SNC_WRITE_SCOPE_PREFIX",
	"SNC_AUDIT_ENABLED",
	"SNC_AUDIT_LOG"
] as const;

const original = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

function setEnv(values: Partial<Record<(typeof KEYS)[number], string>>) {
	for (const key of KEYS) {
		delete process.env[key];
	}
	for (const [key, value] of Object.entries(values)) {
		process.env[key] = value as string;
	}
}

describe("getWritePolicy", () => {
	afterEach(() => {
		for (const key of KEYS) {
			const value = original[key];
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	});

	it("defaults to writes, scripting and auditing enabled", () => {
		setEnv({});

		const policy = getWritePolicy();

		expect(policy.writeEnabled).toBe(true);
		expect(policy.scriptingEnabled).toBe(true);
		expect(policy.auditEnabled).toBe(true);
		expect(policy.auditLogPath).toBeUndefined();
		expect(policy.tableDenylist.size).toBe(0);
		expect(policy.scopePrefixes).toEqual([]);
	});

	it("turns off only writes when SNC_WRITE_ENABLED=false", () => {
		setEnv({ SNC_WRITE_ENABLED: "false" });

		const policy = getWritePolicy();

		expect(policy.writeEnabled).toBe(false);
		expect(policy.scriptingEnabled).toBe(true);
		expect(policy.auditEnabled).toBe(true);
	});

	it("trims and lowercases denylist entries, dropping blanks", () => {
		setEnv({
			SNC_TABLE_DENYLIST: " Sys_User , cmdb_ci ,, ",
			SNC_FIELD_DENYLIST: " Password , Secret_Field ",
			SNC_WRITE_SCOPE_PREFIX: " X_My_App , x_other "
		});

		const policy = getWritePolicy();

		expect(policy.tableDenylist).toEqual(new Set(["sys_user", "cmdb_ci"]));
		expect(policy.scopePrefixes).toEqual(["x_my_app", "x_other"]);
		expect(policy.fieldDenylist.has("secret_field")).toBe(true);
	});

	it("always includes the built-in credential fields", () => {
		setEnv({ SNC_FIELD_DENYLIST: "some_custom_field" });

		const policy = getWritePolicy();

		expect(policy.fieldDenylist.has("password")).toBe(true);
		expect(policy.fieldDenylist.has("user_password")).toBe(true);
		expect(policy.fieldDenylist.has("sys_user.password")).toBe(true);
		expect(policy.fieldDenylist.has("sys_user.user_password")).toBe(true);
		expect(policy.fieldDenylist.has("some_custom_field")).toBe(true);
	});

	it("reads the audit log path and re-reads the environment on every call", () => {
		setEnv({ SNC_AUDIT_LOG: "/tmp/audit.jsonl", SNC_AUDIT_ENABLED: "false" });

		const first = getWritePolicy();
		expect(first.auditLogPath).toBe("/tmp/audit.jsonl");
		expect(first.auditEnabled).toBe(false);

		setEnv({});
		expect(getWritePolicy().writeEnabled).toBe(true);
	});
});
