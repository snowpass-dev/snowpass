/**
 * Update set preview service tests
 *
 * Seam: the table service module, mocked wholesale.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

vi.mock("../table/index.js", () => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn(),
	createTableRecord: vi.fn(),
	updateTableRecord: vi.fn()
}));

import { getTableRecords } from "../table/index.js";
import { previewUpdateSet } from "./previewUpdateSet.js";

const recordsMock = getTableRecords as Mock;

function row(sysId: string, action: string, targetTable: string) {
	return {
		sys_id: sysId,
		name: `${targetTable}_${action}`,
		type: "sys_script",
		target_table: targetTable,
		action,
		sys_updated_on: "2026-01-01 00:00:00"
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("previewUpdateSet", () => {
	it("queries the set's captured updates and aggregates by action and table", async () => {
		recordsMock.mockResolvedValue([
			row("x1", "INSERT_OR_UPDATE", "sys_script"),
			row("x2", "INSERT_OR_UPDATE", "sys_script"),
			row("x3", "DELETE", "sys_script"),
			row("x4", "INSERT_OR_UPDATE", "sys_ui_action")
		]);

		const result = await previewUpdateSet("set-1", "https://acme.service-now.com");

		expect(recordsMock).toHaveBeenCalledWith(
			"sys_update_xml",
			{
				sysparm_query: "update_set=set-1",
				sysparm_fields: "sys_id,name,type,target_table,action,sys_updated_on",
				sysparm_limit: "200"
			},
			false,
			"https://acme.service-now.com"
		);
		expect(result.sys_id).toBe("set-1");
		expect(result.counts).toEqual({
			total: 4,
			by_action: { INSERT_OR_UPDATE: 3, DELETE: 1 },
			by_target_table: { sys_script: 3, sys_ui_action: 1 },
			by_type: { sys_script: 4 }
		});
		expect(result.entries[0]).toEqual({
			sys_id: "x1",
			name: "sys_script_INSERT_OR_UPDATE",
			type: "sys_script",
			target_table: "sys_script",
			action: "INSERT_OR_UPDATE",
			sys_updated_on: "2026-01-01 00:00:00"
		});
		expect(result.truncated).toBe(false);
		expect(result.note).toMatch(/not a deployment plan/);
	});

	it("reports a window that came back full as truncated", async () => {
		recordsMock.mockResolvedValue(
			Array.from({ length: 200 }, (_unused, index) =>
				row(`x${index}`, "INSERT_OR_UPDATE", "sys_script")
			)
		);

		const result = await previewUpdateSet("set-1");

		expect(result.counts.total).toBe(200);
		expect(result.counts.by_action).toEqual({ INSERT_OR_UPDATE: 200 });
		expect(result.counts.by_type).toEqual({ sys_script: 200 });
		expect(result.truncated).toBe(true);
	});

	it("derives the target table from the record name when the platform leaves it blank", async () => {
		const hex = "0123456789abcdef0123456789abcdef";
		const otherHex = "fedcba9876543210fedcba9876543210";
		recordsMock.mockResolvedValue([
			{
				sys_id: "x1",
				name: `sys_script_include_${hex}`,
				type: "Script Include",
				target_table: "",
				action: "INSERT_OR_UPDATE"
			},
			{
				sys_id: "x2",
				name: `sys_script_include_${otherHex}`,
				type: "Script Include",
				target_table: "",
				action: "INSERT_OR_UPDATE"
			},
			{
				sys_id: "x3",
				name: `sys_properties_${hex}`,
				type: "System Property",
				target_table: "",
				action: "INSERT_OR_UPDATE"
			}
		]);

		const result = await previewUpdateSet("set-1");

		expect(result.counts.by_target_table).toEqual({
			sys_script_include: 2,
			sys_properties: 1
		});
		expect(result.counts.by_type).toEqual({ "Script Include": 2, "System Property": 1 });
		expect(result.entries[0].target_table).toBe("sys_script_include");
	});

	it("keeps unknown for a record with no target table and an unparseable name", async () => {
		const hex = "0123456789abcdef0123456789abcdef";
		recordsMock.mockResolvedValue([
			{ sys_id: "x1", name: "orphan", type: "", target_table: "" },
			{ sys_id: "x2", name: `sys_script_${hex}`, type: "" }
		]);

		const result = await previewUpdateSet("set-1");

		expect(result.counts.by_target_table).toEqual({ unknown: 1, sys_script: 1 });
		expect(result.counts.by_type).toEqual({ unknown: 2 });
		expect(result.entries[0]).toEqual({ sys_id: "x1", name: "orphan" });
	});

	it("is not truncated for a small set and labels entries with no action", async () => {
		recordsMock.mockResolvedValue([
			{ sys_id: "x1", name: "orphan", type: "sys_script", target_table: "" }
		]);

		const result = await previewUpdateSet("set-1");

		expect(result.truncated).toBe(false);
		expect(result.counts.by_action).toEqual({ unknown: 1 });
		expect(result.entries[0]).toEqual({
			sys_id: "x1",
			name: "orphan",
			type: "sys_script"
		});
	});
});
