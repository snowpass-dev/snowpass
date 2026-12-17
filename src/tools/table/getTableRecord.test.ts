/**
 * getTableRecord tool unit tests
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
import { tableRecordTool, handleGetTableRecord } from "./getTableRecord.js";

// Sample mock record
const mockRecord = {
	sys_id: "record_123",
	number: "INC0010001",
	short_description: "Test incident",
	state: "1"
};

function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("getTableRecord tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tableRecordTool definition", () => {
		it("should have the correct name", () => {
			expect(tableRecordTool.name).toBe("get_table_record");
		});

		it("should have a description", () => {
			expect(tableRecordTool.description).toBeDefined();
		});

		it("should require table parameter", () => {
			expect(tableRecordTool.inputSchema.required).toContain("table");
		});

		it("should have sys_id as nullable optional parameter", () => {
			const props = tableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.sys_id).toBeDefined();
			expect(props.sys_id.nullable).toBe(true);
		});

		it("should have name as nullable optional parameter", () => {
			const props = tableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.name).toBeDefined();
			expect(props.name.nullable).toBe(true);
		});

		it("should have fields as an optional string parameter", () => {
			const props = tableRecordTool.inputSchema.properties as Record<string, any>;
			expect(props.fields).toBeDefined();
			expect(props.fields.type).toBe("string");
			// Same shape as get_table_data's fields property.
			expect(props.fields.nullable).toBeUndefined();
			expect(tableRecordTool.inputSchema.required).not.toContain("fields");
		});
	});


	describe("handleGetTableRecord", () => {
		it("should return error when neither sys_id nor name provided", async () => {
			const result = await handleGetTableRecord({ table: "incident" });

			expect(result.content[0].text).toContain("Error");
			expect(result.content[0].text).toContain("Must provide either sys_id or name");
		});

		it("should fetch by sys_id when provided", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockRecord })
			);

			const result = await handleGetTableRecord({
				table: "incident",
				sys_id: "record_123"
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/incident/record_123");
		});

		it("should prioritize sys_id over name", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockRecord })
			);

			await handleGetTableRecord({
				table: "incident",
				sys_id: "record_123",
				name: "some_name"
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			// Should use direct sys_id fetch, not query
			expect(calledUrl).toContain("/incident/record_123");
			expect(calledUrl).not.toContain("sysparm_query");
		});

		it("should fetch by name when sys_id not provided", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: [mockRecord] })
			);

			await handleGetTableRecord({
				table: "incident",
				name: "INC0010001"
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("sysparm_query=name%3DINC0010001");
			expect(calledUrl).toContain("sysparm_limit=1");
		});

		it("should return record in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockRecord })
			);

			const result = await handleGetTableRecord({
				table: "incident",
				sys_id: "record_123"
			});

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should return valid JSON", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: mockRecord })
			);

			const result = await handleGetTableRecord({
				table: "incident",
				sys_id: "record_123"
			});

			expect(() => JSON.parse(result.content[0].text)).not.toThrow();
		});

		it("should handle different tables", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: { sys_id: "user_123", user_name: "john.doe" } })
			);

			await handleGetTableRecord({
				table: "sys_user",
				sys_id: "user_123"
			});

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/table/sys_user/user_123");
		});

		describe("fields projection", () => {
			function calledUrl(): URL {
				return new URL((request as Mock).mock.calls[0][0]);
			}

			it("returns the full record and sends no sysparm_fields when fields is omitted", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockRecord }));

				const result = await handleGetTableRecord({ table: "incident", sys_id: "record_123" });

				expect(calledUrl().searchParams.has("sysparm_fields")).toBe(false);
				expect(JSON.parse(result.content[0].text)).toEqual(mockRecord);
			});

			it("requests a single field", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: { number: "INC0010001" } })
				);

				const result = await handleGetTableRecord({
					table: "incident",
					sys_id: "record_123",
					fields: "number"
				});

				expect(calledUrl().searchParams.get("sysparm_fields")).toBe("number");
				expect(JSON.parse(result.content[0].text)).toEqual({ number: "INC0010001" });
			});

			it("requests multiple fields", async () => {
				const projected = { number: "INC0010001", state: "1" };
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: projected }));

				const result = await handleGetTableRecord({
					table: "incident",
					sys_id: "record_123",
					fields: "number,state"
				});

				expect(calledUrl().searchParams.get("sysparm_fields")).toBe("number,state");
				expect(JSON.parse(result.content[0].text)).toEqual(projected);
			});

			it("passes unknown fields through and returns what ServiceNow sends back", async () => {
				// The Table API silently leaves unknown columns out of the result.
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: { number: "INC0010001" } })
				);

				const result = await handleGetTableRecord({
					table: "incident",
					sys_id: "record_123",
					fields: "number,u_does_not_exist"
				});

				expect(calledUrl().searchParams.get("sysparm_fields")).toBe(
					"number,u_does_not_exist"
				);
				expect(JSON.parse(result.content[0].text)).toEqual({ number: "INC0010001" });
			});

			it("normalizes a malformed field list before sending it", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockRecord }));

				await handleGetTableRecord({
					table: "incident",
					sys_id: "record_123",
					fields: " number, ,state,, "
				});

				expect(calledUrl().searchParams.get("sysparm_fields")).toBe("number,state");
			});

			it("falls back to the full record when the field list has no usable entries", async () => {
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: mockRecord }));

				const result = await handleGetTableRecord({
					table: "incident",
					sys_id: "record_123",
					fields: " , , "
				});

				expect(calledUrl().searchParams.has("sysparm_fields")).toBe(false);
				expect(JSON.parse(result.content[0].text)).toEqual(mockRecord);
			});

			it("applies fields on the name-based lookup too", async () => {
				(request as Mock).mockResolvedValueOnce(
					createMockResponse({ result: [{ name: "widget", sys_id: "w1" }] })
				);

				await handleGetTableRecord({
					table: "sp_widget",
					name: "widget",
					fields: "name,sys_id"
				});

				const url = calledUrl();
				expect(url.searchParams.get("sysparm_query")).toBe("name=widget");
				expect(url.searchParams.get("sysparm_limit")).toBe("1");
				expect(url.searchParams.get("sysparm_fields")).toBe("name,sys_id");
			});

			it("does not redact sensitive fields the caller asks for", async () => {
				const projected = { user_name: "admin", user_password: "hashed-value" };
				(request as Mock).mockResolvedValueOnce(createMockResponse({ result: projected }));

				const result = await handleGetTableRecord({
					table: "sys_user",
					sys_id: "user_123",
					fields: "user_name,user_password"
				});

				expect(JSON.parse(result.content[0].text)).toEqual(projected);
			});
		});
	});
});
