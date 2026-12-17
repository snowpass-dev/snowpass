/**
 * create_table_record: match_on / if_exists and post-write verification
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const svc = {
	createTableRecord: vi.fn(),
	updateTableRecord: vi.fn(),
	getTableRecords: vi.fn(),
	getMandatoryFields: vi.fn()
};
vi.mock("../../services/index.js", () => ({
	createTableRecord: (...a: unknown[]) => svc.createTableRecord(...a),
	updateTableRecord: (...a: unknown[]) => svc.updateTableRecord(...a),
	getTableRecords: (...a: unknown[]) => svc.getTableRecords(...a),
	getMandatoryFields: (...a: unknown[]) => svc.getMandatoryFields(...a)
}));
vi.mock("../../services/table/tableGet.js", () => ({
	getTableRecords: (...a: unknown[]) => svc.getTableRecords(...a)
}));
const getTableMetadata = vi.fn();
vi.mock("../../services/table/tableMetadata.js", () => ({
	getTableMetadata: (...a: unknown[]) => getTableMetadata(...a)
}));
vi.mock("@utils/tableResolver.js", () => ({
	resolveTableToName: vi.fn(async (t: string) => t),
	TableResolutionError: class extends Error {}
}));
vi.mock("@utils/scopeResolver.js", () => ({ resolveScopeToSysId: vi.fn(async () => "") }));

import { handleCreateTableRecord } from "./createTableRecord.js";
import { clearColumnCache } from "@utils/tableSchema.js";

const text = (r: { content: { text: string }[] }) => r.content[0].text;
const json = (r: { content: { text: string }[] }) => JSON.parse(text(r));

describe("create_table_record match_on / if_exists", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearColumnCache();
		getTableMetadata.mockResolvedValue({
			result: { columns: { name: { internal_type: "string" }, value: { internal_type: "string" } } }
		});
		svc.createTableRecord.mockImplementation(async (_t: string, data: any) => ({
			sys_id: "n".repeat(32),
			...data
		}));
	});

	const base = {
		table: "sys_properties",
		data: { name: "x.flag", value: "true" },
		validateMandatoryFields: false,
		match_on: ["name"]
	};

	it("creates when nothing matches", async () => {
		svc.getTableRecords.mockResolvedValue([]);
		const body = json(await handleCreateTableRecord(base));
		expect(body.action).toBe("created");
		expect(body.verified).toBe(true);
		expect(svc.getTableRecords.mock.calls[0][1].sysparm_query).toBe("name=x.flag");
	});

	it("errors by default when a record matches, and creates nothing", async () => {
		svc.getTableRecords.mockResolvedValue([{ sys_id: "e".repeat(32), name: "x.flag" }]);
		const result = await handleCreateTableRecord(base);
		expect(result.isError).toBe(true);
		expect(text(result)).toContain("already matches name=x.flag");
		expect(svc.createTableRecord).not.toHaveBeenCalled();
	});

	it("skips and returns the existing record", async () => {
		svc.getTableRecords.mockResolvedValue([{ sys_id: "e".repeat(32) }]);
		const body = json(await handleCreateTableRecord({ ...base, if_exists: "skip" }));
		expect(body.action).toBe("skipped");
		expect(body.record.sys_id).toBe("e".repeat(32));
		expect(svc.createTableRecord).not.toHaveBeenCalled();
	});

	it("updates the single existing record", async () => {
		svc.getTableRecords.mockResolvedValue([{ sys_id: "e".repeat(32) }]);
		svc.updateTableRecord.mockResolvedValue({ sys_id: "e".repeat(32), name: "x.flag", value: "true" });
		const body = json(await handleCreateTableRecord({ ...base, if_exists: "update" }));
		expect(body.action).toBe("updated");
		expect(svc.updateTableRecord.mock.calls[0][1]).toBe("e".repeat(32));
	});

	it("refuses to update when several records match", async () => {
		svc.getTableRecords.mockResolvedValue([{ sys_id: "1".repeat(32) }, { sys_id: "2".repeat(32) }]);
		const result = await handleCreateTableRecord({ ...base, if_exists: "update" });
		expect(text(result)).toContain("2 records match");
		expect(svc.updateTableRecord).not.toHaveBeenCalled();
	});

	it("refuses a match_on field that is not on the table (it would match everything)", async () => {
		const result = await handleCreateTableRecord({ ...base, data: { nme: "x" }, match_on: ["nme"] });
		expect(text(result)).toContain("not fields on sys_properties");
		expect(svc.getTableRecords).not.toHaveBeenCalled();
	});

	it("refuses a match_on field missing from data", async () => {
		const result = await handleCreateTableRecord({ ...base, match_on: ["value", "description"] });
		expect(text(result)).toContain("description are not in data");
	});

	it("escapes carets in match values", async () => {
		svc.getTableRecords.mockResolvedValue([]);
		await handleCreateTableRecord({ ...base, data: { name: "a^b" } });
		expect(svc.getTableRecords.mock.calls[0][1].sysparm_query).toBe("name=a^^b");
	});

	it("flags fields the instance dropped on create", async () => {
		svc.getTableRecords.mockResolvedValue([]);
		svc.createTableRecord.mockResolvedValue({ sys_id: "n".repeat(32), name: "x.flag" });
		const body = json(
			await handleCreateTableRecord({ ...base, data: { name: "x.flag", vaule: "true" } })
		);
		expect(body.verified).toBe(false);
		expect(body.verification.ignored).toEqual(["vaule"]);
	});
});
