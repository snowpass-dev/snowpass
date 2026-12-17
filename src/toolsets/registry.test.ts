/**
 * Integrity checks on the real registry: every tool and toolset the server
 * ships, not mocks.
 */
import { describe, it, expect } from "vitest";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { TOOLSETS, DEV_TOOLSET_IDS, DEPRECATED_TOOLSET_ALIASES } from "./index.js";

const ALL_TOOLS = TOOLSETS.flatMap((toolset) => toolset.tools);
const TOOLSET_IDS = new Set(TOOLSETS.map((toolset) => toolset.id));
const RESERVED_TOKENS = ["all", "default", "dev"];

function entryFor(name: string) {
	const tool = ALL_TOOLS.find((candidate) => candidate.definition.name === name);
	if (!tool) throw new Error(`No tool named ${name}`);
	return tool;
}

describe("tool registry integrity", () => {
	it("has unique tool names across all toolsets", () => {
		const names = ALL_TOOLS.map((tool) => tool.definition.name);
		const duplicates = names.filter((name, i) => names.indexOf(name) !== i);
		expect(duplicates).toEqual([]);
	});

	it("has unique toolset ids, each with a description", () => {
		expect(TOOLSET_IDS.size).toBe(TOOLSETS.length);
		for (const toolset of TOOLSETS) {
			expect(toolset.description.length, toolset.id).toBeGreaterThan(0);
			expect(toolset.tools.length, toolset.id).toBeGreaterThan(0);
		}
	});

	it("only names known toolset ids in its groups and aliases", () => {
		const named = [
			...DEV_TOOLSET_IDS,
			...Object.values(DEPRECATED_TOOLSET_ALIASES)
		];
		expect(named.filter((id) => !TOOLSET_IDS.has(id))).toEqual([]);
	});

	it("keeps alias names apart from toolset ids and reserved tokens", () => {
		const aliases = Object.keys(DEPRECATED_TOOLSET_ALIASES);
		for (const alias of aliases) {
			expect(TOOLSET_IDS.has(alias), alias).toBe(false);
			expect(RESERVED_TOKENS, alias).not.toContain(alias);
		}
	});

	it("gives every tool a handler", () => {
		for (const tool of ALL_TOOLS) {
			expect(typeof tool.handle, tool.definition.name).toBe("function");
		}
	});

	it("ships no sampling-dependent tools", () => {
		const sampling = ALL_TOOLS.filter((tool) => tool.requiresSampling).map(
			(tool) => tool.definition.name
		);
		expect(sampling).toEqual([]);
	});

	it("registers every entry defined under src/tools in a toolset", () => {
		// An entry left out of its category's `tools` array would silently vanish
		// from tools/list.
		const defined = execSync(
			"grep -r '= defineTool(' src/tools --include='*.ts' --exclude='*.test.ts' | wc -l",
			{ cwd: fileURLToPath(new URL("../..", import.meta.url)) }
		);
		expect(ALL_TOOLS.length).toBe(Number(String(defined).trim()));
	});

	it("routes each tool to its handler", () => {
		// Pins the tool → handler pairs so a copy-pasted `handle:` shows up in review.
		const routes = Object.fromEntries(
			ALL_TOOLS.map((tool) => [tool.definition.name, tool.handle.name])
		);
		expect(routes).toMatchSnapshot();
	});

	it("marks every tool that changes data as mutating", () => {
		const KNOWN_MUTATORS = [
			"create_table_record",
			"update_table_record",
			"delete_table_record",
			"delete_table_records",
			"create_table",
			"create_field",
			"create_script_include",
			"execute_background_script",
			"create_table_acl",
			"create_sp_page",
			"create_sp_widget",
			"update_sp_page",
			"update_sp_widget",
			"delete_sp_page",
			"delete_sp_widget",
			"add_widget_to_page",
			"remove_widget_from_page",
			"update_widget_instance",
			"deactivate_widget_instance",
			"upload_attachment",
			"batch_upload_attachments",
			"create_application",
			"app_creator_table_operations",
			"create_update_set",
			"switch_update_set",
			"complete_update_set"
		];
		for (const name of KNOWN_MUTATORS) expect(entryFor(name).mutates, name).toBe(true);
		expect(entryFor("execute_background_script").requiresScripting).toBe(true);
	});

	it("keeps auth tools out of the write gate", () => {
		for (const name of ["reauthenticate_instance", "pair_browser_extension"]) {
			expect(entryFor(name).mutates, name).toBeUndefined();
		}
	});
});
