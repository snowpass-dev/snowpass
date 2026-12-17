/**
 * updateSetCapture unit tests
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const getTableRecords = vi.fn();
vi.mock("../services/table/tableGet.js", () => ({
	getTableRecords: (...a: unknown[]) => getTableRecords(...a)
}));
vi.mock("../services/table/tableMetadata.js", () => ({ getTableMetadata: vi.fn() }));

import { findUpdateSetCapture } from "./updateSetCapture.js";

const META = new Map([["sys_update_name", { name: "sys_update_name", internalType: "string" }]]);
const saved = { sys_update_name: "sys_ui_message_abc" };

describe("findUpdateSetCapture", () => {
	beforeEach(() => vi.clearAllMocks());

	it("skips tables that are not application files", async () => {
		expect(await findUpdateSetCapture({ saved: { sys_id: "x" }, columns: new Map() })).toBeNull();
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("reports the update set and app, looked up by sys_update_name", async () => {
		getTableRecords.mockResolvedValue([
			{
				"update_set.name": "STRY-42 portal",
				"update_set.state": "in progress",
				"application.name": "Acme",
				"application.scope": "x_acme",
				application: { value: "s1" }
			}
		]);
		const capture = await findUpdateSetCapture({ saved, columns: META, expectedScope: { sysId: "s1" } });
		expect(capture).toEqual({
			updateSet: "STRY-42 portal",
			updateSetState: "in progress",
			application: "Acme",
			scope: "x_acme"
		});
		expect(getTableRecords.mock.calls[0][1].sysparm_query).toBe(
			"name=sys_ui_message_abc^ORDERBYDESCsys_updated_on"
		);
	});

	it("warns about the Default set, a closed set, and the wrong app", async () => {
		getTableRecords.mockResolvedValue([
			{
				"update_set.name": "Default",
				"update_set.state": "complete",
				"application.name": "Global",
				"application.scope": "global",
				application: "global"
			}
		]);
		const capture = await findUpdateSetCapture({
			saved,
			columns: META,
			expectedScope: { sysId: "s1", scope: "x_acme" }
		});
		expect(capture?.warning).toContain('"Default" update set');
		expect(capture?.warning).toContain("is complete");
		expect(capture?.warning).toContain("not the requested scope x_acme");
	});

	it("warns when nothing captured the change", async () => {
		getTableRecords.mockResolvedValue([]);
		const capture = await findUpdateSetCapture({ saved, columns: META });
		expect(capture?.warning).toContain("No update set captured this change");
	});

	it("returns null when the lookup fails", async () => {
		getTableRecords.mockRejectedValue(new Error("403"));
		expect(await findUpdateSetCapture({ saved, columns: META })).toBeNull();
	});
});
