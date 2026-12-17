import { describe, it, expect, afterEach } from "vitest";
import { getWritePolicy } from "./writePolicy.js";

const KEYS = [
	"SNOWPASS_WRITE_ENABLED",
	"SNOWPASS_SCRIPTING_ENABLED",
	"SNOWPASS_TABLE_DENYLIST",
	"SNOWPASS_FIELD_DENYLIST",
	"SNOWPASS_WRITE_SCOPE_PREFIX",
	"SNOWPASS_AUDIT_ENABLED",
	"SNOWPASS_AUDIT_LOG"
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

	it("turns off only writes when SNOWPASS_WRITE_ENABLED=false", () => {
		setEnv({ SNOWPASS_WRITE_ENABLED: "false" });

		const policy = getWritePolicy();

		expect(policy.writeEnabled).toBe(false);
		expect(policy.scriptingEnabled).toBe(true);
		expect(policy.auditEnabled).toBe(true);
	});

	it("trims and lowercases denylist entries, dropping blanks", () => {
		setEnv({
			SNOWPASS_TABLE_DENYLIST: " Sys_User , cmdb_ci ,, ",
			SNOWPASS_FIELD_DENYLIST: " Password , Secret_Field ",
			SNOWPASS_WRITE_SCOPE_PREFIX: " X_My_App , x_other "
		});

		const policy = getWritePolicy();

		expect(policy.tableDenylist).toEqual(new Set(["sys_user", "cmdb_ci"]));
		expect(policy.scopePrefixes).toEqual(["x_my_app", "x_other"]);
		expect(policy.fieldDenylist.has("secret_field")).toBe(true);
	});

	it("always includes the built-in credential fields", () => {
		setEnv({ SNOWPASS_FIELD_DENYLIST: "some_custom_field" });

		const policy = getWritePolicy();

		expect(policy.fieldDenylist.has("password")).toBe(true);
		expect(policy.fieldDenylist.has("user_password")).toBe(true);
		expect(policy.fieldDenylist.has("sys_user.password")).toBe(true);
		expect(policy.fieldDenylist.has("sys_user.user_password")).toBe(true);
		expect(policy.fieldDenylist.has("some_custom_field")).toBe(true);
	});

	it("reads the audit log path and re-reads the environment on every call", () => {
		setEnv({ SNOWPASS_AUDIT_LOG: "/tmp/audit.jsonl", SNOWPASS_AUDIT_ENABLED: "false" });

		const first = getWritePolicy();
		expect(first.auditLogPath).toBe("/tmp/audit.jsonl");
		expect(first.auditEnabled).toBe(false);

		setEnv({});
		expect(getWritePolicy().writeEnabled).toBe(true);
	});
});
