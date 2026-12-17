/**
 * getMandatoryFields tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

vi.mock("undici", () => ({
	request: vi.fn()
}));

vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

vi.mock("../../services/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../services/index.js")>();
	return { ...actual, getMandatoryFields: vi.fn() };
});

import { request } from "undici";
import { getMandatoryFields } from "../../services/index.js";
import {
	getMandatoryFieldsEntry,
	getMandatoryFieldsTool,
	handleGetMandatoryFields
} from "./getMandatoryFields.js";

const composite = {
	table: "incident",
	dictionary: [
		{
			field: "short_description",
			source: "dictionary" as const,
			label: "Short description",
			type: "string"
		}
	],
	data_policy: [
		{
			field: "assignment_group",
			source: "data_policy" as const,
			policy: "Incident closure fields",
			applies_when: "state=7"
		}
	]
};

describe("getMandatoryFields tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getMandatoryFieldsTool definition", () => {
		it("should have the correct name", () => {
			expect(getMandatoryFieldsTool.name).toBe("get_mandatory_fields");
		});

		it("should require table", () => {
			expect(getMandatoryFieldsTool.inputSchema.required).toContain("table");
			expect(getMandatoryFieldsTool.inputSchema.required).not.toContain("instanceUrl");
		});

		it("should explain planning use and conditional policy fields", () => {
			const description = getMandatoryFieldsTool.description ?? "";
			expect(description).toContain("plan");
			expect(description).toContain("data-policy");
			expect(description).toContain("condition");
		});

		it("should be a read-only planning tool", () => {
			expect(getMandatoryFieldsEntry.mutates).toBeUndefined();
			expect(getMandatoryFieldsEntry.telemetry).toEqual({ kind: "table", arg: "table" });
		});
	});

	describe("handleGetMandatoryFields", () => {
		it("should ask the service for the table and instance", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce(composite);

			await handleGetMandatoryFields({
				table: "incident",
				instanceUrl: "https://acme.service-now.com"
			});

			expect(getMandatoryFields).toHaveBeenCalledWith(
				"incident",
				"https://acme.service-now.com"
			);
		});

		it("should return the composite as JSON", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce(composite);

			const result = await handleGetMandatoryFields({ table: "incident" });

			expect(result.content).toHaveLength(1);
			const payload = JSON.parse((result.content[0] as { text: string }).text);
			expect(payload).toEqual(composite);
		});

		it("should not contact the instance itself", async () => {
			(getMandatoryFields as Mock).mockResolvedValueOnce(composite);

			await handleGetMandatoryFields({ table: "incident" });

			expect(request).not.toHaveBeenCalled();
		});
	});
});
