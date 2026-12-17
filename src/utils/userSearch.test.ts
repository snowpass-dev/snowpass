import { describe, it, expect, vi } from "vitest";
import { searchUsers } from "./userSearch.js";

const BOSS_SYS_ID = "beef0123456789abcdef0123456789ab";
const BOSS_REF = {
	display_value: "Big Boss",
	link: `https://test.service-now.com/api/now/table/sys_user/${BOSS_SYS_ID}`
};

/** Fetcher that answers the search with `rows` and sys_idIN lookups with the boss row. */
function fakeFetcher(rows: Record<string, any>[]) {
	return vi.fn(async (params: Record<string, string>) => {
		if (params.sysparm_query?.startsWith("sys_idIN")) {
			return [{ sys_id: BOSS_SYS_ID, name: "Big Boss", manager: "" }];
		}
		return rows;
	});
}

describe("searchUsers", () => {
	it("resolves each user's management chain from the manager reference", async () => {
		const fetchUsers = fakeFetcher([
			{ sys_id: "u1", name: "John Doe", manager: BOSS_REF },
			{ sys_id: "u2", name: "John Smith", manager: BOSS_REF }
		]);

		const { data } = await searchUsers({ name: "John" }, fetchUsers);

		expect(data[0].management_chain).toEqual([{ level: 1, name: "Big Boss", sys_id: BOSS_SYS_ID }]);
		expect(data[0].management_chain_text).toBe("Big Boss");
		// Default fields include manager, so it stays in the response.
		expect(data[0].manager).toEqual(BOSS_REF);
		// One search plus one lookup for the shared manager.
		expect(fetchUsers).toHaveBeenCalledTimes(2);
	});

	it("adds manager to custom fields for the walk and drops it from the response", async () => {
		const fetchUsers = fakeFetcher([{ sys_id: "u1", name: "John Doe", manager: BOSS_REF }]);

		const { data } = await searchUsers({ name: "John", fields: " sys_id,name " }, fetchUsers);

		expect(fetchUsers.mock.calls[0][0].sysparm_fields).toBe("sys_id,name,manager");
		expect(data[0]).not.toHaveProperty("manager");
		expect(data[0].management_chain).toHaveLength(1);
	});

	it("leaves fields and records untouched when the chain is off", async () => {
		const rows = [{ sys_id: "u1", name: "John Doe", manager: BOSS_REF }];
		const fetchUsers = fakeFetcher(rows);

		const { data } = await searchUsers(
			{ name: "John", fields: "sys_id,name", include_management_chain: false },
			fetchUsers
		);

		expect(fetchUsers).toHaveBeenCalledTimes(1);
		expect(fetchUsers.mock.calls[0][0].sysparm_fields).toBe("sys_id,name");
		expect(data).toEqual(rows);
	});
});
