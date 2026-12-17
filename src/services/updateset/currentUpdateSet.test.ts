/**
 * Current update set resolution
 *
 * Seam: the table and user service modules, mocked wholesale, so the tests pin
 * the queries the resolver issues and the shape it returns.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

vi.mock("../table/index.js", () => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn()
}));

vi.mock("../user/index.js", () => ({
	getCurrentUser: vi.fn(),
	getUsers: vi.fn()
}));

import { getTableRecord, getTableRecords } from "../table/index.js";
import { getCurrentUser } from "../user/index.js";
import { getCurrentUpdateSet, getCurrentUserSysId } from "./currentUpdateSet.js";

const recordsMock = getTableRecords as Mock;
const recordMock = getTableRecord as Mock;
const currentUserMock = getCurrentUser as Mock;

/** Route a mocked getTableRecords call by table name. */
function respondByTable(responses: Record<string, unknown[]>) {
	recordsMock.mockImplementation((table: string) => Promise.resolve(responses[table] ?? []));
}

beforeEach(() => {
	vi.clearAllMocks();
	// The identity endpoint is the primary source; each test overrides or
	// rejects it deliberately.
	currentUserMock.mockResolvedValue({ user_sys_id: "user-1" });
});

describe("getCurrentUserSysId", () => {
	it("takes the enriched sys_id from the identity endpoint when it is present", async () => {
		currentUserMock.mockResolvedValue({ user_sys_id: "user-fed", sys_id: "user-row" });

		await expect(getCurrentUserSysId("https://acme.service-now.com")).resolves.toBe("user-row");
		expect(currentUserMock).toHaveBeenCalledWith(false, "https://acme.service-now.com");
		expect(recordsMock).not.toHaveBeenCalled();
	});

	it("uses user_sys_id when the enrichment row was not readable", async () => {
		currentUserMock.mockResolvedValue({ user_sys_id: "user-fed" });

		await expect(getCurrentUserSysId()).resolves.toBe("user-fed");
		expect(recordsMock).not.toHaveBeenCalled();
	});

	it("falls back to a single-row sys_user lookup when the identity endpoint throws", async () => {
		currentUserMock.mockRejectedValue(new Error("ServiceNow API error: 403"));
		respondByTable({ sys_user: [{ sys_id: "user-legacy" }] });

		await expect(getCurrentUserSysId("https://acme.service-now.com")).resolves.toBe(
			"user-legacy"
		);
		expect(recordsMock).toHaveBeenCalledWith(
			"sys_user",
			{
				sysparm_query: "sys_id=javascript:gs.getUserID()",
				sysparm_fields: "sys_id",
				sysparm_limit: "2"
			},
			false,
			"https://acme.service-now.com"
		);
	});

	it("refuses a fallback that returns many rows instead of picking the first", async () => {
		currentUserMock.mockRejectedValue(new Error("ServiceNow API error: 403"));
		respondByTable({ sys_user: [{ sys_id: "user-1" }, { sys_id: "user-2" }] });

		await expect(getCurrentUserSysId()).rejects.toThrow(/api\/now\/ui\/user\/current_user/);
	});

	it("reads back the id the platform echoes for a federated caller with no sys_user row", async () => {
		// Observed live: `/api/now/ui/user/current_user` answers `{result: {}}`,
		// and the caller's federated id has no `sys_user` row, so the platform's
		// own answer is the only real evidence of who is calling.
		currentUserMock.mockRejectedValue(new Error("ServiceNow API error: 403"));
		respondByTable({
			sys_user: [],
			sys_user_preference: [
				{ user: { link: "https://acme.service-now.com/api/now/table/sys_user/x", value: "someone@snc" } },
				{ user: { link: "https://acme.service-now.com/api/now/table/sys_user/x", value: "someone@snc" } }
			]
		});

		await expect(getCurrentUserSysId("https://acme.service-now.com")).resolves.toBe("someone@snc");
		expect(recordsMock).toHaveBeenCalledWith(
			"sys_user_preference",
			{
				sysparm_query: "user=javascript:gs.getUserID()",
				sysparm_fields: "user",
				sysparm_limit: "5"
			},
			false,
			"https://acme.service-now.com"
		);
	});

	it("refuses a platform echo that names more than one user", async () => {
		currentUserMock.mockResolvedValue({});
		respondByTable({
			sys_user: [],
			sys_user_preference: [
				{ user: { value: "user-1" } },
				{ user: { value: "user-2" } }
			]
		});

		await expect(getCurrentUserSysId()).rejects.toThrow(/api\/now\/ui\/user\/current_user/);
	});

	it("names the identity endpoint when neither source yields an id", async () => {
		currentUserMock.mockResolvedValue({});
		respondByTable({ sys_user: [] });

		await expect(getCurrentUserSysId()).rejects.toThrow(/api\/now\/ui\/user\/current_user/);
	});
});

describe("getCurrentUpdateSet", () => {
	it("reads the caller's preference and normalises display values", async () => {
		respondByTable({
			sys_user_preference: [{ sys_id: "pref-1", value: "set-9" }]
		});
		recordMock.mockResolvedValue({
			sys_id: { value: "set-9", display_value: "set-9" },
			name: { value: "", display_value: "My Changes" },
			state: { value: "in progress", display_value: "In Progress" },
			description: { value: "things", display_value: "things" },
			application: { value: "app-1", display_value: "My App" },
			is_default: { value: "false", display_value: "false" }
		});

		const result = await getCurrentUpdateSet("https://acme.service-now.com");

		expect(result).toEqual({
			current: {
				sys_id: "set-9",
				name: "My Changes",
				state: "in progress",
				description: "things",
				application: "app-1",
				is_default: false
			},
			source: "preference"
		});
		expect(recordsMock).toHaveBeenCalledWith(
			"sys_user_preference",
			{
				sysparm_query: "name=sys_update_set^user=user-1",
				sysparm_fields: "sys_id,value",
				sysparm_limit: "1"
			},
			false,
			"https://acme.service-now.com"
		);
		expect(recordMock).toHaveBeenCalledWith(
			"sys_update_set",
			"set-9",
			{ sysparm_display_value: "all" },
			undefined,
			"https://acme.service-now.com"
		);
	});

	it("falls back to the instance default set and says switching pins a preference", async () => {
		respondByTable({
			sys_user_preference: [],
			sys_update_set: [
				{
					sys_id: "set-default",
					name: "Default",
					state: "in progress",
					is_default: "true"
				}
			]
		});

		const result = await getCurrentUpdateSet();

		expect(result.source).toBe("default");
		expect(result.current).toEqual({
			sys_id: "set-default",
			name: "Default",
			state: "in progress",
			is_default: true
		});
		expect(result.note).toMatch(/pins a preference for the calling user only/);
		expect(recordsMock).toHaveBeenCalledWith(
			"sys_update_set",
			{
				sysparm_query: "is_default=true^state=in progress",
				sysparm_fields: "sys_id,name,state,description,application,is_default",
				sysparm_limit: "1"
			},
			false,
			undefined
		);
		expect(recordMock).not.toHaveBeenCalled();
	});

	it("reports none when neither a preference nor a default exists", async () => {
		respondByTable({ sys_user_preference: [] });

		await expect(getCurrentUpdateSet()).resolves.toEqual({
			current: null,
			source: "none",
			note: "No update set selected; metadata writes will not be captured."
		});
	});
});
