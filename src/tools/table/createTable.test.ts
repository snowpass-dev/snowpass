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
vi.mock("@utils/scopeResolver.js", () => ({
	resolveScope: vi.fn().mockResolvedValue({ sysId: "scope_sys_id_123", scopeString: "x_test_app" })
}));

vi.mock("@utils/tableResolver.js", () => ({
	resolveTableToName: vi.fn().mockResolvedValue("my_table"),
	TableResolutionError: class TableResolutionError extends Error {}
}));

vi.mock("@utils/fieldTypeResolver.js", () => ({
	validateTableName: vi.fn().mockReturnValue({ isValid: true }),
	validateFieldName: vi.fn().mockReturnValue({ isValid: true })
}));

vi.mock("./createField.js", () => ({
	createFieldOnTable: vi.fn().mockResolvedValue({ success: true, actualFieldName: "x_test_app_my_col" })
}));

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { createTableTool, handleCreateTable } from "./createTable.js";
import { createTableRecord, getTableRecords } from "../../services/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScope } from "@utils/scopeResolver.js";
import { validateTableName, validateFieldName } from "@utils/fieldTypeResolver.js";
import { resolveTableToName, TableResolutionError } from "@utils/tableResolver.js";
import { createFieldOnTable } from "./createField.js";
import { logger } from "@utils/index.js";

describe("createTableTool definition", () => {
	it("has name create_table", () => {
		expect(createTableTool.name).toBe("create_table");
	});

	it("requires name and label", () => {
		expect(createTableTool.inputSchema.required).toContain("name");
		expect(createTableTool.inputSchema.required).toContain("label");
	});
});

describe("handleCreateTable", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		(validateTableName as Mock).mockReturnValue({ isValid: true });
		(validateFieldName as Mock).mockReturnValue({ isValid: true });
		(resolveScope as Mock).mockResolvedValue({ sysId: "scope_sys_id_123", scopeString: "x_test_app" });
		(getTableRecords as Mock).mockResolvedValue([]);
		(createTableRecord as Mock).mockResolvedValue({ sys_id: "table_sys_id_abc", name: "x_test_app_my_table" });
		(createFieldOnTable as Mock).mockResolvedValue({ success: true, actualFieldName: "x_test_app_my_col" });
	});

	it("returns error when table name is invalid", async () => {
		(validateTableName as Mock).mockReturnValue({ isValid: false, error: "Invalid table name format" });

		await handleCreateTable({ name: "Bad Name!", label: "Bad Table" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "Invalid table name format");
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("creates table without columns on happy path", async () => {
		await handleCreateTable({ name: "my_table", label: "My Table", scope: "x_test_app" });

		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_db_object",
			expect.objectContaining({ label: "My Table" }),
			undefined,
			false,
			undefined
		);
		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, label: "My Table" })
		);
		expect(createFieldOnTable).not.toHaveBeenCalled();
	});

	it("creates table with columns and calls createFieldOnTable for each", async () => {
		const columns = [
			{ name: "col_one", type: "string" },
			{ name: "col_two", type: "integer" }
		];

		await handleCreateTable({ name: "my_table", label: "My Table", scope: "x_test_app", columns });

		expect(createFieldOnTable).toHaveBeenCalledTimes(2);
		expect(createFieldOnTable).toHaveBeenCalledWith(
			"x_test_app_my_table",
			expect.objectContaining({ name: "col_one" }),
			"scope_sys_id_123",
			undefined
		);
		expect(createFieldOnTable).toHaveBeenCalledWith(
			"x_test_app_my_table",
			expect.objectContaining({ name: "col_two" }),
			"scope_sys_id_123",
			undefined
		);
		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, columns: expect.any(Array) })
		);
	});

	it("returns error when createTableRecord throws", async () => {
		(createTableRecord as Mock).mockRejectedValue(new Error("API failure"));

		await handleCreateTable({ name: "my_table", label: "My Table" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "API failure");
	});

	it("returns error when scope cannot be resolved", async () => {
		(resolveScope as Mock).mockResolvedValue(null);

		await handleCreateTable({ name: "my_table", label: "My Table" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "Could not resolve scope 'global'");
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("returns error when a custom scope cannot be resolved", async () => {
		(resolveScope as Mock).mockResolvedValue(null);

		await handleCreateTable({ name: "my_table", label: "My Table", scope: "x_missing_app" });

		expect(createToolResponse).toHaveBeenCalledWith(null, "Could not resolve scope 'x_missing_app'");
	});

	it("rejects invalid column names upfront before any writes", async () => {
		(validateFieldName as Mock).mockImplementation((name: string) =>
			name === "Bad Column!"
				? { isValid: false, error: "Field name 'Bad Column!' is invalid" }
				: { isValid: true }
		);

		await handleCreateTable({
			name: "my_table",
			label: "My Table",
			columns: [{ name: "Bad Column!", type: "string" }]
		});

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			expect.stringContaining("Column 'Bad Column!'")
		);
		expect(getTableRecords).not.toHaveBeenCalled();
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("returns error when table already exists", async () => {
		(getTableRecords as Mock).mockResolvedValue([{ sys_id: "existing_1", label: "Existing" }]);

		await handleCreateTable({ name: "my_table", label: "My Table" });

		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			expect.stringContaining("already exists")
		);
		expect(createToolResponse).toHaveBeenCalledWith(
			null,
			expect.stringContaining("existing_1")
		);
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("proceeds when duplicate-table check fails", async () => {
		(getTableRecords as Mock).mockRejectedValue(new Error("dup check down"));

		await handleCreateTable({ name: "my_table", label: "My Table" });

		expect(createTableRecord).toHaveBeenCalled();
		expect(createToolResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
	});

	it("does not double-prefix a name that already starts with the scope", async () => {
		await handleCreateTable({ name: "x_test_app_my_table", label: "My Table", scope: "x_test_app" });

		const record = (createTableRecord as Mock).mock.calls[0][1];
		expect(record.name).toBe("x_test_app_my_table");
	});

	it("maps access flags and is_extendable into the table record", async () => {
		await handleCreateTable({
			name: "locked_table",
			label: "Locked",
			is_extendable: true,
			create_access: false,
			read_access: false,
			update_access: false,
			delete_access: false,
			ws_access: false
		});

		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_db_object",
			expect.objectContaining({
				is_extendable: true,
				create_access: false,
				read_access: false,
				update_access: false,
				delete_access: false,
				ws_access: false
			}),
			undefined,
			false,
			undefined
		);
	});

	it("uses the actual table name returned by ServiceNow and logs auto-prefixing", async () => {
		// Global scope means no local prefixing; the mocked API response name
		// differs from the requested one to simulate server-side auto-prefixing.
		(resolveScope as Mock).mockResolvedValue({ sysId: undefined, scopeString: "global" });
		(createTableRecord as Mock).mockResolvedValue({ sys_id: "table_sys_id_abc", name: "sn_my_table" });

		await handleCreateTable({ name: "my_table", label: "My Table" });

		expect(logger.debug).not.toHaveBeenCalledWith("Table name prefixed with scope", expect.anything());
		expect(logger.info).toHaveBeenCalledWith("Table name was auto-prefixed by ServiceNow", {
			requested: "my_table",
			actual: "sn_my_table"
		});
		expect(createToolResponse).toHaveBeenCalledWith(
			expect.objectContaining({ success: true, table: "sn_my_table", scope: "global" })
		);
	});

	describe("extends flow", () => {
		beforeEach(() => {
			(resolveTableToName as Mock).mockReset().mockImplementation(async (input: string) =>
				input === "Base Label" ? "base_table" : input
			);
			(getTableRecords as Mock).mockImplementation(async (_table: string, params?: Record<string, string>) => {
				const query = params?.sysparm_query ?? "";
				if (query.includes("name=base_table")) return [{ sys_id: "parent_sys_id_9" }];
				return [];
			});
		});

		it("resolves parent table and sets super_class on the record", async () => {
			await handleCreateTable({
				name: "child_table",
				label: "Child",
				extends: "Base Label"
			});

			expect(resolveTableToName).toHaveBeenCalledWith("Base Label", undefined);
			expect(createTableRecord).toHaveBeenCalledWith(
				"sys_db_object",
				expect.objectContaining({
					name: "x_test_app_child_table",
					super_class: "parent_sys_id_9",
					sys_scope: "scope_sys_id_123"
				}),
				undefined,
				false,
				undefined
			);
			expect(createToolResponse).toHaveBeenCalledWith(
				expect.objectContaining({ success: true, extendsTable: "Base Label" })
			);
		});

		it("returns error when parent table cannot be resolved", async () => {
			(resolveTableToName as Mock).mockResolvedValue(null);

			await handleCreateTable({ name: "child_table", label: "Child", extends: "Ghost Parent" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				"Could not resolve parent table 'Ghost Parent'"
			);
			expect(createTableRecord).not.toHaveBeenCalled();
		});

		it("returns error when parent has no sys_db_object record", async () => {
			(getTableRecords as Mock).mockResolvedValue([]);

			await handleCreateTable({ name: "child_table", label: "Child", extends: "Base Label" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				"Could not find sys_db_object record for parent table 'base_table'"
			);
			expect(createTableRecord).not.toHaveBeenCalled();
		});

		it("returns formatted error for TableResolutionError during parent resolution", async () => {
			const { TableResolutionError } = await import("@utils/tableResolver.js");
			(resolveTableToName as Mock).mockRejectedValue(
				new TableResolutionError("parent lookup exploded", "Base Label")
			);

			await handleCreateTable({ name: "child_table", label: "Child", extends: "Base Label" });

			expect(createToolResponse).toHaveBeenCalledWith(
				null,
				expect.stringContaining("Could not resolve parent table 'Base Label': parent lookup exploded")
			);
			expect(createTableRecord).not.toHaveBeenCalled();
		});

		it("rethrows unexpected parent-lookup errors to the outer catch", async () => {
			(getTableRecords as Mock).mockRejectedValue(new Error("parent query blew up"));

			await handleCreateTable({ name: "child_table", label: "Child", extends: "Base Label" });

			expect(createToolResponse).toHaveBeenCalledWith(null, "parent query blew up");
		});
	});

	it("passes instanceUrl through scope resolution, lookups and POST", async () => {
		await handleCreateTable({
			name: "my_table",
			label: "My Table",
			instanceUrl: "https://alt.service-now.com"
		});

		expect(resolveScope).toHaveBeenCalledWith("global", "https://alt.service-now.com");
		expect(getTableRecords).toHaveBeenCalledWith(
			"sys_db_object",
			expect.any(Object),
			false,
			"https://alt.service-now.com"
		);
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_db_object",
			expect.any(Object),
			undefined,
			false,
			"https://alt.service-now.com"
		);
	});
});
