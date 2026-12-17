import { describe, it, expect, afterEach } from "vitest";
import { enforceToolGuard, describeWrite } from "./guardrails.js";
import type { RegisteredTool } from "../toolsets/types.js";

const KEYS = [
	"SNOWPASS_WRITE_ENABLED",
	"SNOWPASS_SCRIPTING_ENABLED",
	"SNOWPASS_TABLE_DENYLIST",
	"SNOWPASS_FIELD_DENYLIST",
	"SNOWPASS_WRITE_SCOPE_PREFIX"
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

function fakeTool(name: string, flags: Partial<RegisteredTool> = {}): RegisteredTool {
	return {
		definition: { name, inputSchema: { type: "object" } },
		handle: async () => ({ content: [] }),
		telemetry: { kind: "none" },
		...flags
	} as RegisteredTool;
}

describe("describeWrite", () => {
	afterEach(() => setEnv({}));

	it("reads the table, sys_id, field names and payload from the arguments", () => {
		const target = describeWrite(fakeTool("update_table_record", { mutates: true }), {
			table: "incident",
			sys_id: "abc123",
			data: { short_description: "hello", state: "2" }
		});

		expect(target.table).toBe("incident");
		expect(target.sysId).toBe("abc123");
		expect(target.fields).toEqual(["short_description", "state"]);
		expect(target.payload).toEqual({ short_description: "hello", state: "2" });
	});

	it("prefers a fixed writeTable and accepts `fields` as a data alias", () => {
		const target = describeWrite(fakeTool("create_script_include", { writeTable: "sys_script_include" }), {
			table: "ignored",
			fields: { name: "x" }
		});

		expect(target.table).toBe("sys_script_include");
		expect(target.fields).toEqual(["name"]);
	});

	it("accepts camelCase sysId", () => {
		const target = describeWrite(fakeTool("update_table_record"), { sysId: "xyz" });
		expect(target.sysId).toBe("xyz");
	});

	it("returns empty fields when there is no data", () => {
		const target = describeWrite(fakeTool("delete_table_record"), { table: "incident" });
		expect(target.fields).toEqual([]);
		expect(target.payload).toBeUndefined();
		expect(target.sysId).toBeUndefined();
	});
});

describe("enforceToolGuard", () => {
	afterEach(() => setEnv({}));

	it("leaves a read-only tool alone even when writes are disabled", () => {
		setEnv({ SNOWPASS_WRITE_ENABLED: "false", SNOWPASS_TABLE_DENYLIST: "incident" });

		const result = enforceToolGuard(fakeTool("get_table_data"), { table: "incident" });

		expect(result.ok).toBe(true);
		expect(result.target.table).toBe("incident");
	});

	it("blocks a mutating tool when writes are disabled", () => {
		setEnv({ SNOWPASS_WRITE_ENABLED: "false" });

		const result = enforceToolGuard(fakeTool("update_table_record", { mutates: true }), {
			table: "incident",
			data: { state: "2" }
		});

		expect(result.ok).toBe(false);
		expect(result.ok === false && result.reason).toBe("write_disabled");
		expect(result.ok === false && result.message).toContain("SNOWPASS_WRITE_ENABLED");
	});

	it("blocks only scripting tools when scripting is disabled", () => {
		setEnv({ SNOWPASS_SCRIPTING_ENABLED: "false" });

		const scripting = enforceToolGuard(
			fakeTool("execute_background_script", { mutates: true, requiresScripting: true, writeGuard: "none" }),
			{}
		);
		expect(scripting.ok === false && scripting.reason).toBe("scripting_disabled");

		const plain = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "incident",
			data: { a: "b" }
		});
		expect(plain.ok).toBe(true);
	});

	it("blocks a denylisted table", () => {
		setEnv({ SNOWPASS_TABLE_DENYLIST: "sys_user" });

		const result = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "SYS_USER",
			data: { name: "x" }
		});

		expect(result.ok === false && result.reason).toBe("table_denied");
	});

	it("blocks a bare denylisted field name", () => {
		setEnv({});

		const result = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "sys_user",
			data: { name: "x", password: "hunter2" }
		});

		expect(result.ok === false && result.reason).toBe("field_denied");
	});

	it("blocks a table-qualified denylisted field", () => {
		setEnv({});

		const result = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "sys_user",
			data: { user_password: "hunter2" }
		});

		expect(result.ok === false && result.reason).toBe("field_denied");
	});

	it("blocks a configured table-qualified field even on another table's bare name", () => {
		setEnv({ SNOWPASS_FIELD_DENYLIST: "incident.secret" });

		const qualified = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "incident",
			data: { secret: "x" }
		});
		expect(qualified.ok === false && qualified.reason).toBe("field_denied");

		const otherTable = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "change_request",
			data: { secret: "x" }
		});
		expect(otherTable.ok).toBe(true);
	});

	it("denies a table outside the allowed scope prefixes", () => {
		setEnv({ SNOWPASS_WRITE_SCOPE_PREFIX: "x_my_app" });

		const denied = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "incident",
			data: { a: "b" }
		});
		expect(denied.ok === false && denied.reason).toBe("scope_denied");

		const allowed = enforceToolGuard(fakeTool("create_table_record", { mutates: true }), {
			table: "x_my_app_ticket",
			data: { a: "b" }
		});
		expect(allowed.ok).toBe(true);
	});

	it("skips the scope-prefix check for metadata guards but still honours the table denylist", () => {
		setEnv({ SNOWPASS_WRITE_SCOPE_PREFIX: "x_my_app" });

		const metadata = enforceToolGuard(
			fakeTool("create_table_acl", { mutates: true, writeGuard: "metadata", writeTable: "sys_security_acl" }),
			{ data: { name: "x" } }
		);
		expect(metadata.ok).toBe(true);

		setEnv({ SNOWPASS_WRITE_SCOPE_PREFIX: "x_my_app", SNOWPASS_TABLE_DENYLIST: "sys_security_acl" });
		const blocked = enforceToolGuard(
			fakeTool("create_table_acl", { mutates: true, writeGuard: "metadata", writeTable: "sys_security_acl" }),
			{ data: { name: "x" } }
		);
		expect(blocked.ok === false && blocked.reason).toBe("table_denied");
	});

	it("returns ok with the resolved target for a non-mutating tool", () => {
		setEnv({ SNOWPASS_WRITE_ENABLED: "false" });

		const result = enforceToolGuard(fakeTool("get_table_data"), {
			table: "incident",
			data: { state: "2" }
		});

		expect(result.ok).toBe(true);
		expect(result.target).toEqual({
			table: "incident",
			sysId: undefined,
			fields: ["state"],
			payload: { state: "2" }
		});
	});
});
