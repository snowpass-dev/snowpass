/**
 * tableResolver utility unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock services
vi.mock("../services/index.js", () => ({
	getTableRecords: vi.fn()
}));

// Mock logger
vi.mock("./index.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn()
	}
}));

// Import after mocks are set up
import { getTableRecords } from "../services/index.js";
import { resolveTableToName, resolveMultipleTables, TableResolutionError } from "./tableResolver.js";

describe("tableResolver", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("TableResolutionError", () => {
		it("should create error with message and tableInfo", () => {
			const error = new TableResolutionError("Test error", "incident");

			expect(error.message).toBe("Test error");
			expect(error.tableInfo).toBe("incident");
			expect(error.name).toBe("TableResolutionError");
		});

		it("should include cause error when provided", () => {
			const cause = new Error("Original error");
			const error = new TableResolutionError("Wrapped error", "sys_user", cause);

			expect(error.cause).toBe(cause);
		});

		it("should be instance of Error", () => {
			const error = new TableResolutionError("Test", "table");

			expect(error).toBeInstanceOf(Error);
		});
	});

	describe("resolveTableToName", () => {
		describe("input validation", () => {
			it("should throw for undefined input", async () => {
				await expect(resolveTableToName(undefined)).rejects.toThrow(TableResolutionError);
			});

			it("should throw for empty string", async () => {
				await expect(resolveTableToName("")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for whitespace-only string", async () => {
				await expect(resolveTableToName("   ")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for invalid characters (semicolon)", async () => {
				await expect(resolveTableToName("table;drop")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for invalid characters (ampersand)", async () => {
				await expect(resolveTableToName("table&other")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for invalid characters (pipe)", async () => {
				await expect(resolveTableToName("table|filter")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for invalid characters (quotes)", async () => {
				await expect(resolveTableToName('table"name')).rejects.toThrow(TableResolutionError);
			});

			it("should throw for invalid characters (backslash)", async () => {
				await expect(resolveTableToName("table\\path")).rejects.toThrow(TableResolutionError);
			});

			it("should throw for input exceeding max length", async () => {
				const longInput = "a".repeat(101);
				await expect(resolveTableToName(longInput)).rejects.toThrow(TableResolutionError);
			});

			it("should trim whitespace from valid input", async () => {
				(getTableRecords as Mock).mockResolvedValueOnce([
					{ name: "incident", label: "Incident", sys_id: "123" }
				]);

				const result = await resolveTableToName("  incident  ");

				expect(result).toBe("incident");
			});
		});

		describe("sys_id resolution", () => {
			it("should resolve table by sys_id", async () => {
				const sysId = "0123456789abcdef0123456789abcdef";
				(getTableRecords as Mock).mockResolvedValueOnce([
					{ name: "incident", label: "Incident", sys_id: sysId }
				]);

				const result = await resolveTableToName(sysId);

				expect(result).toBe("incident");
				expect(getTableRecords).toHaveBeenCalledWith(
					"sys_db_object",
					expect.objectContaining({
						sysparm_query: `sys_id=${sysId}`
					}),
					false,
					undefined
				);
			});

			it("should return null for non-existent sys_id and try other strategies", async () => {
				const sysId = "0123456789abcdef0123456789abcdef";
				// sys_id lookup returns empty
				(getTableRecords as Mock)
					.mockResolvedValueOnce([])
					// exact match lookup
					.mockResolvedValueOnce([])
					// fuzzy search
					.mockResolvedValueOnce([]);

				const result = await resolveTableToName(sysId);

				expect(result).toBeNull();
			});
		});

		describe("name/label resolution", () => {
			it("should resolve table by exact name match", async () => {
				(getTableRecords as Mock).mockResolvedValueOnce([
					{ name: "incident", label: "Incident", sys_id: "123" }
				]);

				const result = await resolveTableToName("incident");

				expect(result).toBe("incident");
			});

			it("should resolve table by exact label match", async () => {
				(getTableRecords as Mock).mockResolvedValueOnce([
					{ name: "incident", label: "Incident", sys_id: "123" }
				]);

				const result = await resolveTableToName("Incident");

				expect(result).toBe("incident");
			});

			it("should use compound query for name OR label", async () => {
				(getTableRecords as Mock).mockResolvedValueOnce([
					{ name: "sys_user", label: "User", sys_id: "456" }
				]);

				await resolveTableToName("sys_user");

				expect(getTableRecords).toHaveBeenCalledWith(
					"sys_db_object",
					expect.objectContaining({
						sysparm_query: "name=sys_user^ORlabel=sys_user"
					}),
					false,
					undefined
				);
			});
		});

		describe("fuzzy search resolution", () => {
			it("should fallback to fuzzy label search when exact match fails", async () => {
				// Exact match returns empty
				(getTableRecords as Mock)
					.mockResolvedValueOnce([])
					// Fuzzy search finds result
					.mockResolvedValueOnce([
						{ name: "incident", label: "Incident Table", sys_id: "123" }
					]);

				const result = await resolveTableToName("Incident");

				expect(result).toBe("incident");
				expect(getTableRecords).toHaveBeenCalledTimes(2);
			});

			it("should use LIKE query for fuzzy search", async () => {
				(getTableRecords as Mock)
					.mockResolvedValueOnce([]) // exact match fails
					.mockResolvedValueOnce([]) // suffix match fails
					.mockResolvedValueOnce([
						{ name: "cmdb_ci", label: "Configuration Item", sys_id: "789" }
					]);

				await resolveTableToName("Configuration");

				const lastCall = (getTableRecords as Mock).mock.calls[2];
				expect(lastCall[1].sysparm_query).toContain("labelLIKE");
			});

			it("should return first match when multiple fuzzy matches found", async () => {
				(getTableRecords as Mock)
					.mockResolvedValueOnce([])
					.mockResolvedValueOnce([
						{ name: "cmdb_ci", label: "Configuration Item", sys_id: "1" },
						{ name: "cmdb_ci_server", label: "Configuration Item Server", sys_id: "2" }
					]);

				const result = await resolveTableToName("Configuration");

				expect(result).toBe("cmdb_ci");
			});
		});

		describe("no matches", () => {
			it("should return null when no table found", async () => {
				// All strategies return empty
				(getTableRecords as Mock)
					.mockResolvedValueOnce([])
					.mockResolvedValueOnce([]);

				const result = await resolveTableToName("nonexistent_table");

				expect(result).toBeNull();
			});
		});

		describe("error handling", () => {
			it("should throw TableResolutionError on API error", async () => {
				(getTableRecords as Mock).mockRejectedValueOnce(new Error("API timeout"));

				await expect(resolveTableToName("incident")).rejects.toThrow(TableResolutionError);
			});

			it("should preserve original error as cause", async () => {
				const apiError = new Error("Connection refused");
				(getTableRecords as Mock).mockRejectedValueOnce(apiError);

				try {
					await resolveTableToName("incident");
					expect.fail("Should have thrown");
				} catch (error) {
					expect(error).toBeInstanceOf(TableResolutionError);
					expect((error as TableResolutionError).cause).toBe(apiError);
				}
			});

			it("should handle invalid response format", async () => {
				(getTableRecords as Mock)
					.mockResolvedValueOnce("invalid")
					.mockResolvedValueOnce([]);

				const result = await resolveTableToName("test_table");

				expect(result).toBeNull();
			});
		});
	});

	describe("resolveMultipleTables", () => {
		it("should return empty map for empty input", async () => {
			const result = await resolveMultipleTables([]);

			expect(result.size).toBe(0);
		});

		it("should resolve multiple tables in batch", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ name: "incident", label: "Incident", sys_id: "1" },
				{ name: "problem", label: "Problem", sys_id: "2" }
			]);

			const result = await resolveMultipleTables(["incident", "problem"]);

			expect(result.get("incident")).toBe("incident");
			expect(result.get("problem")).toBe("problem");
		});

		it("should set null for invalid inputs", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ name: "valid_table", label: "Valid", sys_id: "1" }
			]);

			const result = await resolveMultipleTables(["valid_table", "", "table;injection"]);

			expect(result.get("valid_table")).toBe("valid_table");
			expect(result.get("")).toBeNull();
			expect(result.get("table;injection")).toBeNull();
		});

		it("should set null for unmatched tables", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ name: "incident", label: "Incident", sys_id: "1" }
			]);

			const result = await resolveMultipleTables(["incident", "nonexistent"]);

			expect(result.get("incident")).toBe("incident");
			expect(result.get("nonexistent")).toBeNull();
		});

		it("should handle API error gracefully", async () => {
			(getTableRecords as Mock).mockRejectedValueOnce(new Error("API error"));

			const result = await resolveMultipleTables(["table1", "table2"]);

			expect(result.get("table1")).toBeNull();
			expect(result.get("table2")).toBeNull();
		});

		it("should use compound OR query for efficiency", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([]);

			await resolveMultipleTables(["incident", "problem"]);

			expect(getTableRecords).toHaveBeenCalledTimes(1);
			const query = (getTableRecords as Mock).mock.calls[0][1].sysparm_query;
			expect(query).toContain("^OR");
		});

		it("should handle all invalid inputs", async () => {
			const result = await resolveMultipleTables(["", "  ", "invalid;char"]);

			expect(result.size).toBe(3);
			expect(result.get("")).toBeNull();
			expect(result.get("  ")).toBeNull();
			expect(result.get("invalid;char")).toBeNull();
			expect(getTableRecords).not.toHaveBeenCalled();
		});

		it("should match by both name and label", async () => {
			(getTableRecords as Mock).mockResolvedValueOnce([
				{ name: "incident", label: "Incident", sys_id: "1" },
				{ name: "sys_user", label: "User", sys_id: "2" }
			]);

			const result = await resolveMultipleTables(["incident", "User"]);

			expect(result.get("incident")).toBe("incident");
			expect(result.get("User")).toBe("sys_user");
		});
	});
});
