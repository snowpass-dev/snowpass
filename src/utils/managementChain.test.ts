import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./logger.js", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}));

import { logger } from "./logger.js";
import {
	MANAGER_LOOKUP_FIELDS,
	MAX_MANAGEMENT_CHAIN_DEPTH,
	createSysUserLookup,
	getReferenceSysId,
	resolveManagementChain,
	resolveManagementChains,
	type UserLookup
} from "./managementChain.js";

const INSTANCE = "https://test.service-now.com";

/** 32-hex sys_id ending in the given tag, so ids stay readable in assertions. */
function sid(tag: string): string {
	return tag.padStart(32, "0");
}

/** Reference field as the Table API returns it with sysparm_display_value=true. */
function ref(name: string, sysId: string) {
	return { display_value: name, link: `${INSTANCE}/api/now/table/sys_user/${sysId}` };
}

/** A sys_user row as returned by the manager lookup. */
function userRow(name: string, sysId: string, manager?: { name: string; sysId: string }) {
	return { sys_id: sysId, name, manager: manager ? ref(manager.name, manager.sysId) : "" };
}

/** Lookup backed by an in-memory directory; records every requested id batch. */
function directoryLookup(rows: Record<string, any>[]) {
	const byId = new Map(rows.map((row) => [row.sys_id, row]));
	const calls: string[][] = [];
	const lookup: UserLookup = async (ids) => {
		calls.push([...ids]);
		return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
	};
	return { lookup, calls };
}

const CEO = { name: "Ada Lovelace", sysId: sid("a1") };
const VP = { name: "Grace Hopper", sysId: sid("b2") };
const MGR = { name: "Alan Turing", sysId: sid("c3") };

const DIRECTORY = [
	userRow(CEO.name, CEO.sysId),
	userRow(VP.name, VP.sysId, CEO),
	userRow(MGR.name, MGR.sysId, VP)
];

describe("getReferenceSysId", () => {
	it("reads the sys_id from a Table API path link", () => {
		expect(getReferenceSysId(ref("X", sid("ff")))).toBe(sid("ff"));
	});

	it("reads the sys_id from a ?sys_id= link", () => {
		expect(getReferenceSysId({ display_value: "X", link: `${INSTANCE}/sys_user.do?sys_id=abc` })).toBe(
			"abc"
		);
	});

	it("prefers value when present (display_value=false/all)", () => {
		expect(getReferenceSysId({ value: "v1", link: `${INSTANCE}/api/now/table/sys_user/other` })).toBe(
			"v1"
		);
	});

	it("accepts a bare sys_id string", () => {
		expect(getReferenceSysId(sid("12"))).toBe(sid("12"));
	});

	it("rejects a bare display name, empty values and bad links", () => {
		expect(getReferenceSysId("Alan Turing")).toBe("");
		expect(getReferenceSysId("")).toBe("");
		expect(getReferenceSysId(null)).toBe("");
		expect(getReferenceSysId({ display_value: "X", link: "not a url" })).toBe("");
		expect(getReferenceSysId({ display_value: "X" })).toBe("");
	});
});

describe("createSysUserLookup", () => {
	it("queries sys_user by sys_idIN with the manager lookup fields", async () => {
		const fetchUsers = vi.fn().mockResolvedValue([]);

		await createSysUserLookup(fetchUsers)(["a", "b"]);

		expect(fetchUsers).toHaveBeenCalledWith({
			sysparm_query: "sys_idINa,b",
			sysparm_fields: MANAGER_LOOKUP_FIELDS,
			sysparm_limit: "2"
		});
	});
});

describe("resolveManagementChain", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns an empty chain and text when the user has no manager", async () => {
		const { lookup, calls } = directoryLookup(DIRECTORY);

		const result = await resolveManagementChain({ sys_id: sid("u1"), manager: "" }, lookup);

		expect(result).toEqual({ management_chain: [], management_chain_text: "" });
		expect(calls).toHaveLength(0);
	});

	it("walks manager references and orders the chain top-down", async () => {
		const { lookup } = directoryLookup(DIRECTORY);

		const result = await resolveManagementChain(
			{ sys_id: sid("u1"), manager: ref(MGR.name, MGR.sysId) },
			lookup
		);

		expect(result.management_chain).toEqual([
			{ level: 1, name: CEO.name, sys_id: CEO.sysId },
			{ level: 2, name: VP.name, sys_id: VP.sysId },
			{ level: 3, name: MGR.name, sys_id: MGR.sysId }
		]);
		expect(result.management_chain_text).toBe(
			["Ada Lovelace", "└─ Grace Hopper", "   └─ Alan Turing"].join("\n")
		);
	});

	it("seeds cycle detection with the user's own sys_id (user_sys_id on current_user payloads)", async () => {
		const self = sid("e5");
		const { lookup } = directoryLookup([userRow("Boss", sid("d4"), { name: "Me", sysId: self })]);

		const result = await resolveManagementChain(
			{ user_sys_id: self, manager: ref("Boss", sid("d4")) },
			lookup
		);

		expect(result.management_chain).toEqual([{ level: 1, name: "Boss", sys_id: sid("d4") }]);
	});

	it("stops at a cycle between managers", async () => {
		const a = { name: "A", sysId: sid("aa") };
		const b = { name: "B", sysId: sid("bb") };
		const { lookup } = directoryLookup([userRow("A", a.sysId, b), userRow("B", b.sysId, a)]);

		const result = await resolveManagementChain(
			{ sys_id: sid("u1"), manager: ref(a.name, a.sysId) },
			lookup
		);

		expect(result.management_chain.map((e) => e.name)).toEqual(["B", "A"]);
	});

	it("stops at the max depth", async () => {
		// A 15-deep line: m1 reports to m2 ... m14 reports to m15.
		const m = (n: number) => ({ name: `M${n}`, sysId: sid(String(100 + n)) });
		const rows = Array.from({ length: 15 }, (_, i) =>
			userRow(m(i + 1).name, m(i + 1).sysId, i < 14 ? m(i + 2) : undefined)
		);
		const { lookup, calls } = directoryLookup(rows);

		const result = await resolveManagementChain(
			{ sys_id: sid("u1"), manager: ref(m(1).name, m(1).sysId) },
			lookup
		);

		expect(result.management_chain).toHaveLength(MAX_MANAGEMENT_CHAIN_DEPTH);
		expect(result.management_chain[0].name).toBe(`M${MAX_MANAGEMENT_CHAIN_DEPTH}`);
		expect(result.management_chain.at(-1)?.name).toBe("M1");
		expect(calls).toHaveLength(MAX_MANAGEMENT_CHAIN_DEPTH);
	});

	it("keeps the reference's name and stops when a manager record can't be read", async () => {
		const hidden = sid("99");
		const { lookup } = directoryLookup([userRow(MGR.name, MGR.sysId, { name: "Hidden", sysId: hidden })]);

		const result = await resolveManagementChain(
			{ sys_id: sid("u1"), manager: ref(MGR.name, MGR.sysId) },
			lookup
		);

		expect(result.management_chain).toEqual([
			{ level: 1, name: "Hidden", sys_id: hidden },
			{ level: 2, name: MGR.name, sys_id: MGR.sysId }
		]);
	});

	it("returns the partial chain and warns when a lookup fails", async () => {
		const lookup: UserLookup = vi
			.fn()
			.mockResolvedValueOnce([userRow(MGR.name, MGR.sysId, VP)])
			.mockRejectedValueOnce(new Error("ServiceNow API error: 403"));

		const result = await resolveManagementChain(
			{ sys_id: sid("u1"), manager: ref(MGR.name, MGR.sysId) },
			lookup
		);

		expect(result.management_chain).toEqual([
			{ level: 1, name: VP.name, sys_id: VP.sysId },
			{ level: 2, name: MGR.name, sys_id: MGR.sysId }
		]);
		expect(logger.warn).toHaveBeenCalledWith(
			"Management chain lookup failed; returning the partial chain",
			expect.objectContaining({ depth: 2, error: "ServiceNow API error: 403" })
		);
	});
});

describe("resolveManagementChains", () => {
	it("fetches shared managers once per level across all records", async () => {
		const { lookup, calls } = directoryLookup(DIRECTORY);
		const users = [
			{ sys_id: sid("u1"), manager: ref(MGR.name, MGR.sysId) },
			{ sys_id: sid("u2"), manager: ref(MGR.name, MGR.sysId) },
			{ sys_id: sid("u3"), manager: ref(VP.name, VP.sysId) },
			{ sys_id: sid("u4"), manager: "" }
		];

		const results = await resolveManagementChains(users, lookup);

		expect(results.map((r) => r.management_chain.length)).toEqual([3, 3, 2, 0]);
		// Level 1: MGR + VP; level 2: CEO (VP already known); then nothing left.
		expect(calls).toEqual([[MGR.sysId, VP.sysId], [CEO.sysId]]);
	});
});
