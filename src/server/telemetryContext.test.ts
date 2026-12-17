/**
 * Tests for telemetry context_key derivation: each case names a real tool, so
 * this also pins every tool's telemetry declaration in the registry.
 */
import { describe, it, expect } from "vitest";
import { contextKeyFor } from "./telemetryContext.js";
import { TOOLSETS } from "../toolsets/index.js";

function extractContext(toolName: string, args: Record<string, unknown> | undefined): string {
	const tool = TOOLSETS.flatMap((t) => t.tools).find((t) => t.definition.name === toolName);
	if (!tool) throw new Error(`no such tool: ${toolName}`);
	return contextKeyFor(tool.telemetry, args);
}

describe("telemetry context key", () => {
	it("get_table_data with table -> table name", () => {
		expect(extractContext("get_table_data", { table: "incident" })).toBe("incident");
	});

	it("get_table_data with no args -> _", () => {
		expect(extractContext("get_table_data", {})).toBe("_");
	});

	it("get_security_info with table -> table name", () => {
		expect(extractContext("get_security_info", { table: "change_request" })).toBe(
			"change_request"
		);
	});

	it("upload_attachment uses tableName arg", () => {
		expect(extractContext("upload_attachment", { tableName: "incident" })).toBe("incident");
	});

	it("get_sp_widget -> widget", () => {
		expect(extractContext("get_sp_widget", {})).toBe("widget");
	});

	it("create_sp_page -> page", () => {
		expect(extractContext("create_sp_page", {})).toBe("page");
	});

	it("add_widget_to_page -> widget_instance", () => {
		expect(extractContext("add_widget_to_page", {})).toBe("widget_instance");
	});

	it("get_page_layout -> widget_instance", () => {
		expect(extractContext("get_page_layout", {})).toBe("widget_instance");
	});

	it("create_application -> app", () => {
		expect(extractContext("create_application", {})).toBe("app");
	});

	it("create_script_include -> script_include", () => {
		expect(extractContext("create_script_include", {})).toBe("script_include");
	});

	it("get_me -> user", () => {
		expect(extractContext("get_me", {})).toBe("user");
	});

	it("create_table uses the name arg (the table it creates)", () => {
		expect(extractContext("create_table", { name: "u_demo" })).toBe("u_demo");
	});

	it("sanitizes invalid table names to _", () => {
		// Mixed-case is normalized to lowercase (ServiceNow table names are case-insensitive)
		expect(extractContext("get_table_data", { table: "MyTable" })).toBe("mytable");
		// URL injection attempt
		expect(extractContext("get_table_data", { table: "http://evil.com" })).toBe("_");
		// Non-string type
		expect(extractContext("get_table_data", { table: 123 })).toBe("_");
		// Exceeds 80-char max
		expect(extractContext("get_table_data", { table: "a".repeat(100) })).toBe("_");
		// Valid lowercase table name passes through unchanged
		expect(extractContext("get_table_data", { table: "sys_user_group" })).toBe("sys_user_group");
	});

	it("upload_attachment with invalid tableName -> _", () => {
		expect(extractContext("upload_attachment", { tableName: "Bad-Name!" })).toBe("_");
		expect(extractContext("upload_attachment", {})).toBe("_");
	});

	it("batch_upload_attachments uses tableName arg", () => {
		expect(extractContext("batch_upload_attachments", { tableName: "incident" })).toBe(
			"incident"
		);
	});

	it("get_attachment_metadata uses tableName arg", () => {
		expect(extractContext("get_attachment_metadata", { tableName: "kb_knowledge" })).toBe(
			"kb_knowledge"
		);
	});

	it("all sp widget tools -> widget", () => {
		for (const t of [
			"get_sp_widgets",
			"get_sp_widget",
			"create_sp_widget",
			"update_sp_widget",
			"delete_sp_widget"
		]) {
			expect(extractContext(t, {})).toBe("widget");
		}
	});

	it("all sp page tools -> page", () => {
		for (const t of [
			"get_sp_pages",
			"get_sp_page",
			"create_sp_page",
			"update_sp_page",
			"delete_sp_page"
		]) {
			expect(extractContext(t, {})).toBe("page");
		}
	});

	it("all sp instance/layout tools -> widget_instance", () => {
		for (const t of [
			"add_widget_to_page",
			"remove_widget_from_page",
			"update_widget_instance",
			"deactivate_widget_instance",
			"get_page_layout"
		]) {
			expect(extractContext(t, {})).toBe("widget_instance");
		}
	});

	it("get_template_status / app_creator_table_operations -> app", () => {
		expect(extractContext("get_template_status", {})).toBe("app");
		expect(extractContext("app_creator_table_operations", {})).toBe("app");
	});

	it("get_user -> user", () => {
		expect(extractContext("get_user", {})).toBe("user");
	});

	it("undefined args is treated as empty object", () => {
		expect(extractContext("get_table_data", undefined)).toBe("_");
		expect(extractContext("get_sp_widget", undefined)).toBe("widget");
	});
});

describe("contextKeyFor", () => {
	it("returns a fixed key regardless of args", () => {
		expect(contextKeyFor({ kind: "fixed", key: "story" }, { table: "incident" })).toBe("story");
	});

	it("reads and sanitizes the named table arg", () => {
		expect(contextKeyFor({ kind: "table", arg: "tableName" }, { tableName: " Incident " })).toBe(
			"incident"
		);
		expect(contextKeyFor({ kind: "table", arg: "tableName" }, { table: "incident" })).toBe("_");
	});

	it("returns _ for none", () => {
		expect(contextKeyFor({ kind: "none" }, { table: "incident" })).toBe("_");
	});
});
