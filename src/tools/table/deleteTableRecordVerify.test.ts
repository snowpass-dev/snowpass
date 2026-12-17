/**
 * delete_table_record: read-back after delete, 404 wording, scope
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const svc = { deleteTableRecord: vi.fn(), deleteTableRecords: vi.fn(), getTableRecord: vi.fn() };
vi.mock("../../services/index.js", () => ({
	deleteTableRecord: (...a: unknown[]) => svc.deleteTableRecord(...a),
	deleteTableRecords: (...a: unknown[]) => svc.deleteTableRecords(...a),
	getTableRecord: (...a: unknown[]) => svc.getTableRecord(...a)
}));
const resolveScope = vi.fn();
vi.mock("@utils/scopeResolver.js", () => ({ resolveScope: (...a: unknown[]) => resolveScope(...a) }));

import { handleDeleteTableRecord } from "./deleteTableRecord.js";

const text = (r: any) => r.content[0].text as string;

describe("delete_table_record verification", () => {
	beforeEach(() => vi.clearAllMocks());

	it("confirms the record is gone", async () => {
		svc.deleteTableRecord.mockResolvedValue({});
		svc.getTableRecord.mockRejectedValue(new Error("ServiceNow API error: 404 - No Record found"));
		const r = await handleDeleteTableRecord({ table: "incident", sys_id: "a" });
		expect(JSON.parse(text(r))).toMatchObject({ success: true, verified: true });
	});

	it("reports a delete that a business rule aborted", async () => {
		svc.deleteTableRecord.mockResolvedValue({});
		svc.getTableRecord.mockResolvedValue({ sys_id: "a" });
		const r = await handleDeleteTableRecord({ table: "incident", sys_id: "a" });
		expect(r.isError).toBe(true);
		expect(text(r)).toContain("still exists");
	});

	it("explains a 404 instead of claiming a delete", async () => {
		svc.deleteTableRecord.mockRejectedValue(new Error("ServiceNow API error: 404 - No Record found"));
		const r = await handleDeleteTableRecord({ table: "incident", sys_id: "a" });
		expect(text(r)).toContain("Nothing was deleted");
		expect(text(r)).toContain("already be gone");
	});

	it("sends the resolved scope and refuses an unknown one", async () => {
		resolveScope.mockResolvedValueOnce({ sysId: "s1", scopeString: "x_acme" });
		svc.deleteTableRecord.mockResolvedValue({});
		svc.getTableRecord.mockRejectedValue(new Error("404"));
		await handleDeleteTableRecord({ table: "x_acme_t", sys_id: "a", scope: "x_acme" });
		expect(svc.deleteTableRecord.mock.calls[0][4]).toEqual({ sysparm_transaction_scope: "s1" });

		resolveScope.mockResolvedValueOnce(undefined);
		const r = await handleDeleteTableRecord({ table: "x_acme_t", sys_id: "a", scope: "x_nope" });
		expect(text(r)).toContain('Scope "x_nope" was not found');
	});
});
