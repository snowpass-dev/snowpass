/**
 * Table Metadata service unit tests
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
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import { getTableMetadata } from "./tableMetadata.js";

// Sample mock metadata
const mockMetadata = {
	result: {
		columns: [
			{
				name: "sys_id",
				label: "Sys ID",
				type: "GUID",
				max_length: 32,
				mandatory: true
			},
			{
				name: "number",
				label: "Number",
				type: "string",
				max_length: 40,
				mandatory: false
			},
			{
				name: "short_description",
				label: "Short description",
				type: "string",
				max_length: 160,
				mandatory: false
			},
			{
				name: "state",
				label: "State",
				type: "integer",
				choices: [
					{ value: "1", label: "New" },
					{ value: "2", label: "In Progress" },
					{ value: "3", label: "On Hold" },
					{ value: "6", label: "Resolved" },
					{ value: "7", label: "Closed" }
				]
			}
		],
		label: "Incident",
		name: "incident"
	}
};

/**
 * Helper to create mock response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = mockMetadata, headers = {} } = options;
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

describe("tableMetadata", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getTableMetadata", () => {
		it("should fetch metadata for a table", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			const result = await getTableMetadata("incident");

			expect(result).toEqual(mockMetadata);
		});

		it("should call undici request with correct UI metadata URL", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			await getTableMetadata("incident");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/ui/meta/incident");
		});

		it("should use GET method", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			await getTableMetadata("incident");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("GET");
		});

		it("should include Accept header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			await getTableMetadata("incident");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers.Accept).toBe("application/json");
		});

		it("should include authorization header", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			await getTableMetadata("incident");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should return metadata with columns info", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			const result = await getTableMetadata("incident");

			expect(result.result).toHaveProperty("columns");
			expect(Array.isArray(result.result.columns)).toBe(true);
			expect(result.result.columns.length).toBeGreaterThan(0);
		});

		it("should return table label and name", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			const result = await getTableMetadata("incident");

			expect(result.result).toHaveProperty("label", "Incident");
			expect(result.result).toHaveProperty("name", "incident");
		});

		it("should work with different table names", async () => {
			const sysUserMetadata = {
				result: {
					columns: [{ name: "user_name", label: "User name", type: "string" }],
					label: "User",
					name: "sys_user"
				}
			};

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: sysUserMetadata
				})
			);

			const result = await getTableMetadata("sys_user");

			expect(result.result.name).toBe("sys_user");
			expect(result.result.label).toBe("User");
		});

		it("should throw error for non-existent table", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 404,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Table not found" } })
				}
			});

			await expect(getTableMetadata("nonexistent_table")).rejects.toThrow(
				"Failed to fetch table metadata: 404"
			);
		});

		it("should throw error for 401 unauthorized", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 401,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Unauthorized" } })
				}
			});

			await expect(getTableMetadata("incident")).rejects.toThrow(
				"Failed to fetch table metadata: 401"
			);
		});

		it("should throw error for 500 server error", async () => {
			(request as Mock).mockResolvedValueOnce({
				statusCode: 500,
				body: {
					json: vi.fn().mockResolvedValue({ error: { message: "Internal error" } })
				}
			});

			await expect(getTableMetadata("incident")).rejects.toThrow(
				"Failed to fetch table metadata: 500"
			);
		});

		it("should handle metadata with choice fields", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			const result = await getTableMetadata("incident");

			const stateColumn = result.result.columns.find((c: any) => c.name === "state");
			expect(stateColumn).toBeDefined();
			expect(stateColumn.choices).toBeDefined();
			expect(Array.isArray(stateColumn.choices)).toBe(true);
		});

		it("should handle metadata with mandatory fields", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: mockMetadata
				})
			);

			const result = await getTableMetadata("incident");

			const sysIdColumn = result.result.columns.find((c: any) => c.name === "sys_id");
			expect(sysIdColumn).toBeDefined();
			expect(sysIdColumn.mandatory).toBe(true);
		});
	});
});
