import { describe, it, expect } from "vitest";
import {
	MGMT_LEVEL_FIELDS,
	getMgmtFieldsCsv,
	parseManagementChain,
	stripMgmtLevelFields
} from "./managementChain.js";

describe("getMgmtFieldsCsv", () => {
	it("returns a string containing u_mgmt_level1 and u_mgmt_level11", () => {
		const csv = getMgmtFieldsCsv();
		expect(csv).toContain("u_mgmt_level1");
		expect(csv).toContain("u_mgmt_level11");
	});

	it("contains exactly 10 commas for 11 fields", () => {
		const csv = getMgmtFieldsCsv();
		const commaCount = (csv.match(/,/g) || []).length;
		expect(commaCount).toBe(10);
	});
});

describe("MGMT_LEVEL_FIELDS", () => {
	it("has length 11", () => {
		expect(MGMT_LEVEL_FIELDS).toHaveLength(11);
	});

	it("first is u_mgmt_level1, last is u_mgmt_level11", () => {
		expect(MGMT_LEVEL_FIELDS[0]).toBe("u_mgmt_level1");
		expect(MGMT_LEVEL_FIELDS[10]).toBe("u_mgmt_level11");
	});
});

describe("parseManagementChain", () => {
	it("empty record returns empty chain and empty text", () => {
		const result = parseManagementChain({});
		expect(result.management_chain).toEqual([]);
		expect(result.management_chain_text).toBe("");
	});

	it("parses string values into chain with level and name", () => {
		const result = parseManagementChain({
			u_mgmt_level1: "Alice",
			u_mgmt_level2: "Bob"
		});

		expect(result.management_chain).toHaveLength(2);
		expect(result.management_chain[0]).toEqual({ level: 1, name: "Alice", sys_id: "" });
		expect(result.management_chain[1]).toEqual({ level: 2, name: "Bob", sys_id: "" });
	});

	it("string values produce correct management_chain_text", () => {
		const result = parseManagementChain({
			u_mgmt_level1: "Alice",
			u_mgmt_level2: "Bob"
		});

		expect(result.management_chain_text).toContain("Alice");
		expect(result.management_chain_text).toContain("Bob");
		expect(result.management_chain_text.split("\n")[0]).toBe("Alice");
		expect(result.management_chain_text.split("\n")[1]).toContain("└─");
		expect(result.management_chain_text.split("\n")[1]).toContain("Bob");
	});

	it("extracts sys_id from reference field with display_value and link", () => {
		const result = parseManagementChain({
			u_mgmt_level1: {
				display_value: "Alice",
				link: "https://example.service-now.com/sys_user?sys_id=abc123&other=param"
			}
		});

		expect(result.management_chain[0].sys_id).toBe("abc123");
	});

	it("returns empty sys_id for link without sys_id param", () => {
		const result = parseManagementChain({
			u_mgmt_level1: {
				display_value: "Alice",
				link: "https://example.service-now.com/sys_user?other=param"
			}
		});

		expect(result.management_chain[0].sys_id).toBe("");
	});

	it("returns empty sys_id for invalid link URL without throwing", () => {
		const result = parseManagementChain({
			u_mgmt_level1: {
				display_value: "Alice",
				link: "not a valid url"
			}
		});

		expect(result.management_chain[0].sys_id).toBe("");
	});

	it("skips null and empty string values", () => {
		const result = parseManagementChain({
			u_mgmt_level1: "Alice",
			u_mgmt_level2: null,
			u_mgmt_level3: "",
			u_mgmt_level4: "Bob"
		});

		expect(result.management_chain).toHaveLength(2);
		expect(result.management_chain[0].name).toBe("Alice");
		expect(result.management_chain[1].name).toBe("Bob");
	});

	it("includes level 3 even if level 2 is empty", () => {
		const result = parseManagementChain({
			u_mgmt_level1: "Alice",
			u_mgmt_level2: "",
			u_mgmt_level3: "Charlie"
		});

		expect(result.management_chain).toHaveLength(2);
		expect(result.management_chain[1]).toEqual({ level: 3, name: "Charlie", sys_id: "" });
	});

	it("skips object with empty display_value", () => {
		const result = parseManagementChain({
			u_mgmt_level1: { display_value: "", link: "https://example.com" }
		});

		expect(result.management_chain).toHaveLength(0);
	});

	it("builds ASCII tree with correct indentation", () => {
		const result = parseManagementChain({
			u_mgmt_level1: "Level1",
			u_mgmt_level2: "Level2",
			u_mgmt_level3: "Level3"
		});

		const lines = result.management_chain_text.split("\n");
		expect(lines[0]).toBe("Level1");
		expect(lines[1]).toBe("└─ Level2");
		expect(lines[2]).toBe("   └─ Level3");
	});
});

describe("stripMgmtLevelFields", () => {
	it("removes all u_mgmt_level* keys", () => {
		const record = {
			u_mgmt_level1: "Alice",
			u_mgmt_level2: "Bob",
			u_mgmt_level11: "Zoe",
			name: "TestUser",
			sys_id: "12345"
		};

		const cleaned = stripMgmtLevelFields(record);

		expect(cleaned.u_mgmt_level1).toBeUndefined();
		expect(cleaned.u_mgmt_level2).toBeUndefined();
		expect(cleaned.u_mgmt_level11).toBeUndefined();
	});

	it("preserves other fields", () => {
		const record = {
			u_mgmt_level1: "Alice",
			name: "TestUser",
			sys_id: "12345",
			email: "test@example.com"
		};

		const cleaned = stripMgmtLevelFields(record);

		expect(cleaned.name).toBe("TestUser");
		expect(cleaned.sys_id).toBe("12345");
		expect(cleaned.email).toBe("test@example.com");
	});

	it("does not mutate the original record", () => {
		const record = {
			u_mgmt_level1: "Alice",
			name: "TestUser"
		};
		const original = { ...record };

		stripMgmtLevelFields(record);

		expect(record).toEqual(original);
	});
});
