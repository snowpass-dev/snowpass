/**
 * createField tool unit tests
 *
 * Mocks the service boundary (../../services/index.js) and util boundaries
 * exactly as imported by createField.ts. fieldTypeResolver is intentionally
 * NOT mocked so real validation branches (name format, reference requirement,
 * default max_length, alias resolution) are exercised.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn(),
	getTableRecords: vi.fn()
}));

vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

vi.mock("@utils/tableResolver.js", () => ({
	resolveTableToName: vi.fn(),
	TableResolutionError: class TableResolutionError extends Error {
		tableInfo: string;
		constructor(message: string, tableInfo: string) {
			super(message);
			this.tableInfo = tableInfo;
		}
	}
}));

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { createFieldTool, handleCreateField, createFieldOnTable } from "./createField.js";
import { createTableRecord, getTableRecords } from "../../services/index.js";
import { resolveTableToName, TableResolutionError } from "@utils/tableResolver.js";
import { createToolResponse } from "@utils/toolHelpers.js";

/**
 * Re-establish deterministic defaults after wiping ALL implementations.
 * mockReset clears call history AND once-queues AND implementations, which
 * prevents unconsumed mockResolvedValueOnce values leaking FIFO across tests.
 */
function resetServiceMocks() {
	(getTableRecords as Mock).mockReset().mockImplementation(async (table: string) => {
		if (table === "sys_db_object") return [];
		if (table === "sys_dictionary") return [];
		return [];
	});
	(createTableRecord as Mock)
		.mockReset()
		.mockImplementation(async (table: string, record?: Record<string, any>) => {
			if (table === "sys_choice") return { sys_id: `choice_sys_${(createTableRecord as Mock).mock.calls.length}` };
			return { sys_id: "field_sys_id_1", element: `u_${record?.element ?? "field"}` };
		});
	(resolveTableToName as Mock)
		.mockReset()
		.mockImplementation(async (input: string) => (input === "ghost_table" ? null : input));
}

describe("createFieldTool definition", () => {
	it("has name create_field", () => {
		expect(createFieldTool.name).toBe("create_field");
	});

	it("requires table, name and type", () => {
		expect(createFieldTool.inputSchema.required).toContain("table");
		expect(createFieldTool.inputSchema.required).toContain("name");
		expect(createFieldTool.inputSchema.required).toContain("type");
	});

	it("exposes instanceUrl property", () => {
		const props = createFieldTool.inputSchema.properties as Record<string, any>;
		expect(props.instanceUrl).toBeDefined();
	});
});

describe("createFieldOnTable", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetServiceMocks();
	});

	it("rejects invalid field name before any service call", async () => {
		const result = await createFieldOnTable("my_table", { name: "Bad Name!", type: "string" });

		expect(result.success).toBe(false);
		expect(result.error).toContain("invalid");
		expect(getTableRecords).not.toHaveBeenCalled();
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("rejects empty field name", async () => {
		const result = await createFieldOnTable("my_table", { name: "", type: "string" });

		expect(result.success).toBe(false);
		expect(result.error).toContain("cannot be empty");
	});

	it("rejects reference type without a reference table", async () => {
		const result = await createFieldOnTable("my_table", { name: "caller", type: "reference" });

		expect(result.success).toBe(false);
		expect(result.error).toContain("'reference' requires a 'reference' parameter");
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("returns error when field already exists on the table", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_dictionary") {
				return [{ sys_id: "dup_sys_id", element: "color", column_label: "Color" }];
			}
			return [];
		});

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(false);
		expect(result.error).toContain("already exists");
		expect(result.error).toContain("dup_sys_id");
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("proceeds when duplicate check fails", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_dictionary") throw new Error("dup check boom");
			return [];
		});

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(true);
		expect(createTableRecord).toHaveBeenCalledTimes(1);
	});

	it("stringifies non-Error duplicate-check failures", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_dictionary") throw "dup check string failure";
			return [];
		});

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(true);
	});

	it("creates a string field with default max_length 40 and label fallback", async () => {
		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(true);
		expect(result.fieldSysId).toBe("field_sys_id_1");
		expect(result.actualFieldName).toBe("u_color");
		expect(result.choices).toBeUndefined();

		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_dictionary",
			expect.objectContaining({
				name: "my_table",
				element: "color",
				column_label: "color",
				internal_type: "string",
				max_length: 40,
				mandatory: false,
				display: false,
				read_only: false,
				unique: false
			}),
			undefined,
			false,
			undefined
		);
	});

	it("maps explicit options into the dictionary record", async () => {
		await createFieldOnTable("my_table", {
			name: "color",
			type: "String",
			label: "Favorite Color",
			mandatory: true,
			display: true,
			read_only: true,
			unique: true,
			max_length: 128,
			default_value: "red",
			reference_qual: "active=true",
			attributes: "edge_encryption_enabled=true"
		});

		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_dictionary",
			expect.objectContaining({
				internal_type: "string",
				column_label: "Favorite Color",
				mandatory: true,
				display: true,
				read_only: true,
				unique: true,
				max_length: 128,
				default_value: "red",
				reference_qual: "active=true",
				attributes: "edge_encryption_enabled=true"
			}),
			undefined,
			false,
			undefined
		);
	});

	it("omits max_length for types without a default when not specified", async () => {
		await createFieldOnTable("my_table", { name: "count", type: "integer" });

		const record = (createTableRecord as Mock).mock.calls[0][1];
		expect(record.max_length).toBeUndefined();
		expect("max_length" in record).toBe(false);
	});

	it("assigns sys_scope when scopeSysId provided", async () => {
		await createFieldOnTable("my_table", { name: "color", type: "string" }, "scope_sys_9");

		const record = (createTableRecord as Mock).mock.calls[0][1];
		expect(record.sys_scope).toBe("scope_sys_9");
	});

	it("resolves reference table and sets it on the record", async () => {
		(resolveTableToName as Mock).mockImplementation(async (input: string) =>
			input === "CMDB CI" ? "cmdb_ci" : input
		);

		const result = await createFieldOnTable("my_table", {
			name: "caller",
			type: "reference",
			reference: "CMDB CI"
		});

		expect(resolveTableToName).toHaveBeenCalledWith("CMDB CI", undefined);
		expect(result.success).toBe(true);
		const record = (createTableRecord as Mock).mock.calls[0][1];
		expect(record.reference).toBe("cmdb_ci");
	});

	it("returns error when reference table cannot be resolved", async () => {
		(resolveTableToName as Mock).mockResolvedValue(null);

		const result = await createFieldOnTable("my_table", {
			name: "caller",
			type: "reference",
			reference: "ghost_table"
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain("Could not resolve reference table 'ghost_table'");
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("returns error when reference resolution throws", async () => {
		(resolveTableToName as Mock).mockRejectedValue(new Error("resolver down"));

		const result = await createFieldOnTable("my_table", {
			name: "caller",
			type: "reference",
			reference: "incident"
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain("Failed to resolve reference table 'incident'");
		expect(result.error).toContain("resolver down");
	});

	it("stringifies non-Error reference resolution failures", async () => {
		(resolveTableToName as Mock).mockRejectedValue("resolver string failure");

		const result = await createFieldOnTable("my_table", {
			name: "caller",
			type: "reference",
			reference: "incident"
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain("resolver string failure");
	});

	it("creates choice records with auto sequence and default inactive flag", async () => {
		const result = await createFieldOnTable("my_table", {
			name: "priority",
			type: "choice",
			choices: [
				{ label: "Low", value: "1" },
				{ label: "High", value: "2" }
			]
		});

		expect(result.success).toBe(true);
		expect(result.choices).toHaveLength(2);

		// First call is the sys_dictionary POST, next two are sys_choice POSTs
		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect(dictRecord.choice).toBe(1); // auto-set because choices were provided

		const firstChoice = (createTableRecord as Mock).mock.calls[1];
		expect(firstChoice[0]).toBe("sys_choice");
		expect(firstChoice[1]).toEqual(
			expect.objectContaining({
				name: "my_table",
				element: "u_priority",
				value: "1",
				label: "Low",
				language: "en",
				sequence: 100,
				inactive: false
			})
		);
		const secondChoice = (createTableRecord as Mock).mock.calls[2][1];
		expect(secondChoice.sequence).toBe(200);

		expect(result.choices).toEqual([
			{ success: true, value: "1", label: "Low", sys_id: expect.any(String) },
			{ success: true, value: "2", label: "High", sys_id: expect.any(String) }
		]);
	});

	it("honors explicit sequence, inactive and choice_type", async () => {
		await createFieldOnTable("my_table", {
			name: "state",
			type: "choice",
			choice_type: 3,
			choices: [{ label: "Open", value: "o", sequence: 5, inactive: true }]
		});

		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect(dictRecord.choice).toBe(3);

		const choiceRecord = (createTableRecord as Mock).mock.calls[1][1];
		expect(choiceRecord.sequence).toBe(5);
		expect(choiceRecord.inactive).toBe(true);
	});

	it("propagates scopeSysId to choice records", async () => {
		await createFieldOnTable(
			"my_table",
			{ name: "state", type: "choice", choices: [{ label: "Open", value: "o" }] },
			"scope_sys_7"
		);

		const choiceRecord = (createTableRecord as Mock).mock.calls[1][1];
		expect(choiceRecord.sys_scope).toBe("scope_sys_7");
	});

	it("records per-choice failures without failing the field", async () => {
		(createTableRecord as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_choice") throw new Error("choice insert failed");
			return { sys_id: "field_sys_id_1", element: "u_state" };
		});

		const result = await createFieldOnTable("my_table", {
			name: "state",
			type: "choice",
			choices: [{ label: "Open", value: "o" }]
		});

		expect(result.success).toBe(true);
		expect(result.choices).toEqual([
			{ success: false, value: "o", label: "Open", error: "choice insert failed" }
		]);
	});

	it("treats non-Error choice failures as string messages", async () => {
		(createTableRecord as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_choice") throw "plain string failure";
			return { sys_id: "field_sys_id_1", element: "u_state" };
		});

		const result = await createFieldOnTable("my_table", {
			name: "state",
			type: "choice",
			choices: [{ label: "Open", value: "o" }]
		});

		expect(result.choices?.[0]).toEqual({
			success: false,
			value: "o",
			label: "Open",
			error: "plain string failure"
		});
	});

	it("ignores empty choices array (no choice records, no choice key)", async () => {
		const result = await createFieldOnTable("my_table", {
			name: "state",
			type: "string",
			choices: []
		});

		expect(result.success).toBe(true);
		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect("choice" in dictRecord).toBe(false);
		expect(createTableRecord).toHaveBeenCalledTimes(1);
	});

	it("falls back to requested name when response has no element", async () => {
		(createTableRecord as Mock).mockReset().mockResolvedValue({ sys_id: "field_sys_id_2" });

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.actualFieldName).toBe("color");
	});

	it("returns error object when dictionary POST throws", async () => {
		(createTableRecord as Mock).mockReset().mockRejectedValue(new Error("POST exploded"));

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(false);
		expect(result.error).toBe("POST exploded");
	});

	it("stringifies non-Error dictionary POST failures", async () => {
		(createTableRecord as Mock).mockReset().mockRejectedValue("POST string failure");

		const result = await createFieldOnTable("my_table", { name: "color", type: "string" });

		expect(result.success).toBe(false);
		expect(result.error).toBe("POST string failure");
	});

	it("passes instanceUrl through to duplicate-check and POST calls", async () => {
		await createFieldOnTable(
			"my_table",
			{ name: "caller", type: "reference", reference: "incident" },
			undefined,
			"https://alt.service-now.com"
		);

		expect(resolveTableToName).toHaveBeenCalledWith("incident", "https://alt.service-now.com");
		expect(getTableRecords).toHaveBeenCalledWith(
			"sys_dictionary",
			expect.any(Object),
			false,
			"https://alt.service-now.com"
		);
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_dictionary",
			expect.any(Object),
			undefined,
			false,
			"https://alt.service-now.com"
		);
	});
});

describe("handleCreateField", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetServiceMocks();
	});

	it("returns error when table cannot be resolved", async () => {
		const result = await handleCreateField({ table: "ghost_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "Could not resolve table 'ghost_table'");
		expect(result.isError).toBe(true);
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("returns formatted error for TableResolutionError", async () => {
		(resolveTableToName as Mock).mockRejectedValue(
			new TableResolutionError("no such table", "ghost_table")
		);

		await handleCreateField({ table: "ghost_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			expect.stringContaining("Could not resolve table 'ghost_table': no such table")
		);
	});

	it("inherits scope via sys_scope.value object shape", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_db_object") {
				return [{ sys_id: "dbo_1", sys_scope: { value: "scope_from_object" }, name: "my_table" }];
			}
			return [];
		});

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect(dictRecord.sys_scope).toBe("scope_from_object");
		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, scopeInherited: true })
		);
	});

	it("inherits scope via plain string sys_scope shape", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_db_object") {
				return [{ sys_id: "dbo_1", sys_scope: "scope_plain_string" }];
			}
			return [];
		});

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect(dictRecord.sys_scope).toBe("scope_plain_string");
	});

	it("proceeds without scope when table record not found", async () => {
		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		const dictRecord = (createTableRecord as Mock).mock.calls[0][1];
		expect("sys_scope" in dictRecord).toBe(false);
		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, scopeInherited: false })
		);
	});

	it("proceeds without scope when scope lookup throws", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_db_object") throw new Error("scope lookup failed");
			return [];
		});

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, scopeInherited: false })
		);
	});

	it("stringifies non-Error scope lookup failures and falls back to requested field name", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_db_object") throw "scope string failure";
			return [];
		});
		(createTableRecord as Mock).mockReset().mockResolvedValue({ sys_id: "field_sys_id_3" });

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, field: "color", scopeInherited: false })
		);
	});

	it("shapes success payload with resolved alias type and actual field name", async () => {
		await handleCreateField({
			table: "my_table",
			name: "opened_at",
			type: "datetime",
			label: "Opened At"
		});

		expect(createToolResponse).toHaveBeenCalledWith({
			success: true,
			table: "my_table",
			field: "u_opened_at",
			type: "glide_date_time",
			fieldSysId: "field_sys_id_1",
			choices: undefined,
			scopeInherited: false
		});
	});

	it("includes choices in payload when choices created", async () => {
		await handleCreateField({
			table: "my_table",
			name: "priority",
			type: "choice",
			choices: [{ label: "Low", value: "1" }]
		});

		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({
				success: true,
				choices: [{ success: true, value: "1", label: "Low", sys_id: expect.any(String) }]
			})
		);
	});

	it("surfaces createFieldOnTable failure as error response", async () => {
		(getTableRecords as Mock).mockImplementation(async (table: string) => {
			if (table === "sys_dictionary") {
				return [{ sys_id: "dup_1", column_label: "Color" }];
			}
			return [];
		});

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			expect.stringContaining("already exists")
		);
	});

	it("catches unexpected errors and returns their message", async () => {
		(resolveTableToName as Mock).mockRejectedValue(new Error("unexpected boom"));

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "unexpected boom");
	});

	it("stringifies non-Error unexpected throws", async () => {
		(resolveTableToName as Mock).mockRejectedValue("raw failure");

		await handleCreateField({ table: "my_table", name: "color", type: "string" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "raw failure");
	});

	it("passes instanceUrl through the whole flow", async () => {
		await handleCreateField({
			table: "my_table",
			name: "color",
			type: "string",
			instanceUrl: "https://elsewhere.service-now.com"
		});

		expect(resolveTableToName).toHaveBeenCalledWith(
			"my_table",
			"https://elsewhere.service-now.com"
		);
		expect(getTableRecords).toHaveBeenNthCalledWith(
			1,
			"sys_db_object",
			expect.any(Object),
			false,
			"https://elsewhere.service-now.com"
		);
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_dictionary",
			expect.any(Object),
			undefined,
			false,
			"https://elsewhere.service-now.com"
		);
	});
});
