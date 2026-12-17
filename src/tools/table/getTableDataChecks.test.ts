/**
 * get_table_data pre-flight and post-flight checks
 *
 * The behaviours these guard against were measured on a live instance:
 * an unknown field or operator makes ServiceNow drop the condition and
 * return every row; ORDERBYDESC after the field does not sort; LIKE%x%
 * matches nothing.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const getTableRecords = vi.fn();
const getTableRecordCount = vi.fn();
const getTableMetadata = vi.fn();

vi.mock("../../services/index.js", () => ({
	getTableRecords: (...args: unknown[]) => getTableRecords(...args),
	getTableRecordCount: (...args: unknown[]) => getTableRecordCount(...args)
}));
vi.mock("../../services/table/tableMetadata.js", () => ({
	getTableMetadata: (...args: unknown[]) => getTableMetadata(...args)
}));

import { handleGetTableData, clearTotalCache } from "./getTableData.js";
import { clearColumnCache } from "@utils/tableSchema.js";

const COLUMNS: Record<string, Record<string, any>> = {
	incident: {
		active: { internal_type: "boolean" },
		priority: { internal_type: "integer" },
		state: { internal_type: "integer" },
		short_description: { internal_type: "string" },
		sys_created_on: { internal_type: "glide_date_time" },
		caller_id: { internal_type: "reference", reference: "sys_user" }
	},
	sys_user: { name: { internal_type: "string" }, manager: { internal_type: "reference", reference: "sys_user" } }
};

function payload(result: { content: { text: string }[] }) {
	return JSON.parse(result.content[0].text);
}

function rows(count: number, total: number) {
	getTableRecords.mockResolvedValue({
		result: Array.from({ length: count }, (_, i) => ({ sys_id: String(i) })),
		headers: { "x-total-count": String(total) }
	});
}

describe("get_table_data checks", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearColumnCache();
		clearTotalCache();
		getTableMetadata.mockImplementation(async (table: string) => ({
			result: { columns: COLUMNS[table] ?? {} }
		}));
		getTableRecordCount.mockResolvedValue(9580);
	});

	it("refuses a query on a field that does not exist, without calling the table", async () => {
		const result = await handleGetTableData({ table: "incident", query: "activ=true" });

		expect(result.isError).toBe(true);
		const body = payload(result);
		expect(body.error).toBe("query_check_failed");
		expect(body.unknownFields[0]).toContain('"activ" is not a field on incident');
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("follows dot-walks through reference columns", async () => {
		const result = await handleGetTableData({
			table: "incident",
			query: "caller_id.manager.nmae=Bob"
		});

		expect(payload(result).unknownFields[0]).toContain('"nmae" is not a field on sys_user');
	});

	it("accepts valid dot-walks", async () => {
		rows(1, 1);
		const result = await handleGetTableData({
			table: "incident",
			query: "caller_id.manager.name=Bob"
		});
		expect(result.isError).toBeUndefined();
	});

	it("refuses ORDERBYDESC written after the field and suggests the fix", async () => {
		const body = payload(
			await handleGetTableData({ table: "incident", query: "active=true^sys_created_onORDERBYDESC" })
		);
		expect(body.issues.map((i: any) => i.code)).toContain("orderby_suffix");
		expect(body.suggestions.join(" ")).toContain("active=true^ORDERBYDESCsys_created_on");
	});

	it("refuses LIKE with a % wildcard", async () => {
		const body = payload(
			await handleGetTableData({ table: "incident", query: "short_descriptionLIKE%email%" })
		);
		expect(body.issues.map((i: any) => i.code)).toContain("like_wildcard");
		expect(body.suggestions.join(" ")).toContain("short_descriptionLIKEemail");
	});

	it("runs anyway with skip_query_checks", async () => {
		rows(1, 1);
		const result = await handleGetTableData({
			table: "incident",
			query: "activ=true",
			skip_query_checks: true
		});
		expect(result.isError).toBeUndefined();
		expect(getTableRecords).toHaveBeenCalled();
	});

	it("skips the field check when the schema is unavailable", async () => {
		getTableMetadata.mockRejectedValue(new Error("403"));
		rows(1, 1);
		const result = await handleGetTableData({ table: "incident", query: "anything=1" });
		expect(result.isError).toBeUndefined();
	});

	it("reports meta.total from the instance", async () => {
		rows(2, 2);
		const body = payload(await handleGetTableData({ table: "incident", query: "active=true" }));
		expect(body.meta.total).toBe(2);
		expect(body.warnings).toBeUndefined();
	});

	it("warns when a filter matches every row in the table", async () => {
		rows(20, 9580);
		const body = payload(await handleGetTableData({ table: "incident", query: "priority=1" }));
		expect(body.warnings.join(" ")).toContain("matched all 9580 rows");
	});

	it("does not run the match-all check without a filter", async () => {
		rows(20, 9580);
		await handleGetTableData({ table: "incident" });
		expect(getTableRecordCount).not.toHaveBeenCalled();
	});

	it("warns when the instance counts more rows than it returned on a short page", async () => {
		rows(2, 54);
		const body = payload(await handleGetTableData({ table: "incident", query: "active=true", limit: 5 }));
		expect(body.warnings.join(" ")).toContain("counts 54 matching rows but returned 2");
	});

	it("does not flag the last page of a result as hidden rows", async () => {
		rows(4, 24);
		const body = payload(
			await handleGetTableData({ table: "incident", query: "active=true", offset: 20, limit: 20 })
		);
		expect(body.warnings).toBeUndefined();
	});

	it("passes ^NQ scope warnings through without blocking", async () => {
		rows(3, 3);
		const body = payload(
			await handleGetTableData({ table: "incident", query: "active=true^NQpriority=1^state=2" })
		);
		expect(body.warnings.join(" ")).toContain("^NQ");
	});
});
