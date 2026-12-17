/**
 * Update set CRUD service tests
 *
 * Seam: the table service module, mocked wholesale. The preference store is a
 * one-row in-memory fake so the update path and the read-back are exercised
 * together.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

vi.mock("../table/index.js", () => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn(),
	createTableRecord: vi.fn(),
	updateTableRecord: vi.fn()
}));

vi.mock("../user/index.js", () => ({
	getCurrentUser: vi.fn(),
	getUsers: vi.fn()
}));

import {
	createTableRecord,
	getTableRecord,
	getTableRecords,
	updateTableRecord
} from "../table/index.js";
import { getCurrentUser } from "../user/index.js";
import {
	clampListLimit,
	completeUpdateSet,
	createUpdateSet,
	listUpdateSets,
	switchUpdateSet
} from "./updateSetCrud.js";

const recordsMock = getTableRecords as Mock;
const recordMock = getTableRecord as Mock;
const createMock = createTableRecord as Mock;
const updateMock = updateTableRecord as Mock;
const currentUserMock = getCurrentUser as Mock;

/** One preference row, mutated by the mocked writes like the real table. */
let preference: { sys_id: string; value: string } | null = null;

beforeEach(() => {
	vi.clearAllMocks();
	preference = null;
	currentUserMock.mockResolvedValue({ user_sys_id: "user-1" });

	recordsMock.mockImplementation((table: string) => {
		if (table === "sys_user") return Promise.resolve([{ sys_id: "user-1" }]);
		if (table === "sys_user_preference")
			return Promise.resolve(preference ? [{ ...preference }] : []);
		return Promise.resolve([]);
	});

	createMock.mockImplementation((table: string, data: Record<string, unknown>) => {
		if (table === "sys_user_preference") {
			preference = { sys_id: "pref-new", value: String(data.value) };
			return Promise.resolve({ sys_id: "pref-new", ...data });
		}
		return Promise.resolve({ sys_id: "set-new", ...data });
	});

	updateMock.mockImplementation((table: string, sysId: string, data: Record<string, unknown>) => {
		if (table === "sys_user_preference" && preference) preference.value = String(data.value);
		return Promise.resolve({ sys_id: sysId, ...data });
	});
});

describe("listUpdateSets", () => {
	it("ANDs the filters, orders by name and asks for the summary fields", async () => {
		recordsMock.mockResolvedValue([
			{ sys_id: "set-1", name: "Alpha", state: "in progress", is_default: "true" }
		]);

		const result = await listUpdateSets(
			{ state: "in progress", query: "nameLIKEDeploy", limit: 10 },
			"https://acme.service-now.com"
		);

		expect(recordsMock).toHaveBeenCalledWith(
			"sys_update_set",
			{
				sysparm_query: "state=in progress^nameLIKEDeploy^ORDERBYname",
				sysparm_fields: "sys_id,name,state,description,application,is_default",
				sysparm_limit: "10"
			},
			false,
			"https://acme.service-now.com"
		);
		expect(result).toEqual([
			{ sys_id: "set-1", name: "Alpha", state: "in progress", is_default: true }
		]);
	});

	it("defaults the limit to 50 and clamps requests to 200", async () => {
		recordsMock.mockResolvedValue([]);

		await listUpdateSets({});
		expect(recordsMock.mock.calls[0][1].sysparm_limit).toBe("50");

		await listUpdateSets({ limit: 5000 });
		expect(recordsMock.mock.calls[1][1].sysparm_limit).toBe("200");

		expect(clampListLimit(0)).toBe(1);
	});
});

describe("createUpdateSet", () => {
	it("posts a new set in progress, scoped when a scope sys_id is given", async () => {
		createMock.mockResolvedValue({
			sys_id: "set-new",
			name: "Deploy 1",
			state: "in progress",
			application: "app-1"
		});

		const result = await createUpdateSet(
			{ name: "Deploy 1", description: "notes", applicationSysId: "app-1" },
			"https://acme.service-now.com"
		);

		expect(createMock).toHaveBeenCalledWith(
			"sys_update_set",
			{ name: "Deploy 1", state: "in progress", description: "notes", application: "app-1" },
			undefined,
			false,
			"https://acme.service-now.com"
		);
		expect(result).toEqual({
			sys_id: "set-new",
			name: "Deploy 1",
			state: "in progress",
			application: "app-1"
		});
	});

	it("omits description and application when they are not given", async () => {
		createMock.mockResolvedValue({ sys_id: "set-new", name: "Bare", state: "in progress" });

		await createUpdateSet({ name: "Bare" });

		expect(createMock.mock.calls[0][1]).toEqual({ name: "Bare", state: "in progress" });
	});
});

describe("switchUpdateSet", () => {
	it("patches an existing preference and reports the previous selection", async () => {
		preference = { sys_id: "pref-1", value: "set-old" };

		const result = await switchUpdateSet("set-new");

		expect(updateMock).toHaveBeenCalledWith(
			"sys_user_preference",
			"pref-1",
			{ value: "set-new" },
			false,
			undefined
		);
		expect(createMock).not.toHaveBeenCalled();
		expect(result).toEqual({ previous: "set-old", current: "set-new" });
		expect(preference?.value).toBe("set-new");
	});

	it("creates the preference when the user has none", async () => {
		const result = await switchUpdateSet("set-new", "https://acme.service-now.com");

		expect(updateMock).not.toHaveBeenCalled();
		expect(createMock).toHaveBeenCalledWith(
			"sys_user_preference",
			{ name: "sys_update_set", value: "set-new", user: "user-1", type: "string" },
			undefined,
			false,
			"https://acme.service-now.com"
		);
		expect(result).toEqual({ previous: null, current: "set-new" });
	});

	it("fails when the read-back does not show the new set", async () => {
		// The fake store is never updated: the write appears to succeed but the
		// preference still points at the old set.
		updateMock.mockResolvedValue({ sys_id: "pref-1", value: "set-new" });
		recordsMock.mockImplementation((table: string) => {
			if (table === "sys_user") return Promise.resolve([{ sys_id: "user-1" }]);
			if (table === "sys_user_preference")
				return Promise.resolve([{ sys_id: "pref-1", value: "set-old" }]);
			return Promise.resolve([]);
		});

		await expect(switchUpdateSet("set-new")).rejects.toThrow(
			'Failed to switch the update set: the stored preference is "set-old" instead of "set-new".'
		);
	});
});

describe("completeUpdateSet", () => {
	it("writes nothing when the set is already complete", async () => {
		recordMock.mockResolvedValue({ sys_id: "set-1", name: "Done", state: "complete" });

		const result = await completeUpdateSet("set-1");

		expect(result).toEqual({ sys_id: "set-1", name: "Done", state: "complete" });
		expect(updateMock).not.toHaveBeenCalled();
	});

	it("patches the set to complete and returns the updated record", async () => {
		recordMock.mockResolvedValue({ sys_id: "set-1", name: "Wip", state: "in progress" });
		updateMock.mockResolvedValue({ sys_id: "set-1", name: "Wip", state: "complete" });

		const result = await completeUpdateSet("set-1", "https://acme.service-now.com");

		expect(recordMock).toHaveBeenCalledWith(
			"sys_update_set",
			"set-1",
			undefined,
			undefined,
			"https://acme.service-now.com"
		);
		expect(updateMock).toHaveBeenCalledWith(
			"sys_update_set",
			"set-1",
			{ state: "complete" },
			false,
			"https://acme.service-now.com"
		);
		expect(result).toEqual({ sys_id: "set-1", name: "Wip", state: "complete" });
	});
});
