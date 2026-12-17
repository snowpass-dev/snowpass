/**
 * getTableFields tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { tableFieldsTool, handleGetTableFields } from "./getTableFields.js";

// Sample mock fields from sys_dictionary
const mockDictionaryFields = [
	{
		element: "sys_id",
		column_label: "Sys ID",
		internal_type: "GUID",
		max_length: "32",
		reference: "",
		mandatory: "false",
		read_only: "true"
	},
	{
		element: "short_description",
		column_label: "Short description",
		internal_type: "string",
		max_length: "160",
		reference: "",
		mandatory: "true",
		read_only: "false"
	},
	{
		element: "assigned_to",
		column_label: "Assigned to",
		internal_type: "reference",
		max_length: "32",
		reference: "sys_user",
		mandatory: "false",
		read_only: "false"
	}
];

function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("getTableFields tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableFieldsTool definition", () => {
		it("should have the correct name", () => {
			expect(tableFieldsTool.name).toBe("get_table_fields");
		});

		it("should have a description", () => {
			expect(tableFieldsTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableFieldsTool.inputSchema.required).toContain("table");
		});
	});

	describe("handleGetTableFields", () => {
		it("should return fields in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON array of fields", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			expect(Array.isArray(parsed)).toBe(true);
			expect(parsed.length).toBe(3);
		});

		it("should query sys_dictionary table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			await handleGetTableFields({ table: "incident" });

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_dictionary");
			expect(calledUrl).toContain("sysparm_query=name%3Dincident");
		});

		it("should format field data correctly", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			// Check first field transformation
			const sysIdField = parsed.find((f: any) => f.name === "sys_id");
			expect(sysIdField).toEqual({
				name: "sys_id",
				label: "Sys ID",
				type: "GUID",
				maxLength: "32",
				reference: "",
				mandatory: false,
				readOnly: true
			});
		});

		it("should convert mandatory string to boolean", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			const mandatoryField = parsed.find((f: any) => f.name === "short_description");
			expect(mandatoryField.mandatory).toBe(true);

			const nonMandatoryField = parsed.find((f: any) => f.name === "sys_id");
			expect(nonMandatoryField.mandatory).toBe(false);
		});

		it("should convert read_only string to boolean", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			const readOnlyField = parsed.find((f: any) => f.name === "sys_id");
			expect(readOnlyField.readOnly).toBe(true);
		});

		it("should include reference table for reference fields", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockDictionaryFields })
			);

			const result = await handleGetTableFields({ table: "incident" });
			const parsed = JSON.parse(result.content[0].text);

			const refField = parsed.find((f: any) => f.name === "assigned_to");
			expect(refField.reference).toBe("sys_user");
		});
	});
});
