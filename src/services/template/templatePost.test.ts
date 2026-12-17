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
import { createApplication } from "./templatePost.js";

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

const defaultRoles = [{ name: "admin", description: "Administrator role" }];

describe("templatePost", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("createApplication", () => {
		it("should return parsed result on HTTP 200", async () => {
			const mockResult = { sys_id: "abc123", status: "COMPLETE" };

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: mockResult } })
			);

			const result = await createApplication(
				"template_sys_id_001",
				"My App",
				defaultRoles,
				"scoped",
				"A test application"
			);

			expect(result).toEqual(mockResult);
		});

		it("should return result and headers when returnHeaders is true", async () => {
			const mockResult = { sys_id: "abc123", status: "COMPLETE" };

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: mockResult },
					headers: { "x-request-id": "req-001" }
				})
			);

			const response = await createApplication(
				"template_sys_id_001",
				"My App",
				defaultRoles,
				"scoped",
				"A test application",
				true
			);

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

			await expect(
				createApplication("bad_id", "My App", defaultRoles, "scoped", "desc")
			).rejects.toThrow("ServiceNow API error: 400");
		});

		it("should propagate network errors", async () => {
			(request as Mock).mockRejectedValueOnce(new Error("ECONNREFUSED"));

			await expect(
				createApplication("template_sys_id_001", "My App", defaultRoles, "scoped", "desc")
			).rejects.toThrow("ECONNREFUSED");
		});

		it("should send correct request body shape", async () => {
			const mockResult = { sys_id: "xyz789" };

			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: mockResult } })
			);

			const roles = [{ name: "user", description: "Standard user" }];
			await createApplication("tmpl_001", "Test App", roles, "global", "Short desc");

			const requestOptions = (request as Mock).mock.calls[0][1];
			const body = JSON.parse(requestOptions.body);

			expect(body).toHaveProperty("template_sys_id", "tmpl_001");
			expect(body).toHaveProperty("variables.application_name", "Test App");
			expect(body).toHaveProperty("variables.roles", roles);
			expect(body).toHaveProperty("variables.scope", "global");
			expect(body).toHaveProperty("variables.short_description", "Short desc");
		});

		it("should POST to /api/now/templates", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: { sys_id: "abc" } } })
			);

			await createApplication("tmpl_001", "My App", defaultRoles, "scoped", "desc");

			const calledUrl = (request as Mock).mock.calls[0][0];
			expect(calledUrl).toContain("/api/now/templates");

			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("POST");
		});
	});
});
