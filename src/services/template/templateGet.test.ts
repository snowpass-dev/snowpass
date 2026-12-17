import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("undici", () => ({
	request: vi.fn()
}));

vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		auth: { type: "basic" }
	}
}));

vi.mock("../../auth/index.js", () => ({
	AuthService: {
		getInstance: vi.fn().mockReturnValue({
			getAuthHeaders: vi.fn().mockResolvedValue({ Authorization: "Basic dGVzdDp0ZXN0" })
		})
	},
	withAuthRetry: vi.fn(async (_instanceUrl: string | undefined, fn: any) =>
		fn({ baseUrl: "https://test.service-now.com", authHeaders: { Authorization: "Basic dGVzdDp0ZXN0" } })
	)
}));

import { request } from "undici";
import { getTemplateStatus } from "./templateGet.js";

function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = {}, headers = {} } = options;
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

describe("templateGet", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("getTemplateStatus", () => {
		it("should return parsed result on HTTP 200", async () => {
			const mockResult = {
				status: "COMPLETE",
				outputs: [{ name: "app_scope", value: "x_12345_myapp" }]
			};

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: mockResult } })
			);

			const result = await getTemplateStatus("abc123def456");

			expect(result).toEqual(mockResult);
		});

		it("should include templateInstanceId as query param in URL", async () => {
			const mockResult = { status: "RUNNING", outputs: [] };

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: mockResult } })
			);

			const templateInstanceId = "abc123def456";
			await getTemplateStatus(templateInstanceId);

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/templates/status");
			expect(calledUrl).toContain(`template_instance_id=${templateInstanceId}`);
		});

		it("should return result and headers when returnHeaders is true", async () => {
			const mockResult = { status: "COMPLETE", outputs: [] };

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockResult },
					headers: { "x-request-id": "req-001" }
				})
			);

			const response = await getTemplateStatus("abc123def456", true);

			expect(response).toHaveProperty("result");
			expect(response).toHaveProperty("headers");
			expect((response as any).result).toEqual(mockResult);
		});

		it("should throw on HTTP 400 error", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 400,
					body: { error: { message: "Bad request" } }
				})
			);

			await expect(getTemplateStatus("bad_id")).rejects.toThrow(
				"ServiceNow API error: 400"
			);
		});

		it("should throw on HTTP 404 error", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 404,
					body: { error: { message: "Not found" } }
				})
			);

			await expect(getTemplateStatus("nonexistent_id")).rejects.toThrow(
				"ServiceNow API error: 404"
			);
		});

		it("should propagate network errors", async () => {
			(request as Mock).mockRejectedValueOnce(new Error("ECONNREFUSED"));

			await expect(getTemplateStatus("abc123def456")).rejects.toThrow("ECONNREFUSED");
		});

		it("should include Authorization header in request", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: { status: "COMPLETE", outputs: [] } } })
			);

			await getTemplateStatus("abc123def456");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers).toHaveProperty("Authorization");
			expect(requestOptions.headers.Authorization).toMatch(/^Basic /);
		});

		it("should include Accept header in request", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: { status: "COMPLETE", outputs: [] } } })
			);

			await getTemplateStatus("abc123def456");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.headers.Accept).toBe("application/json");
		});
	});
});
