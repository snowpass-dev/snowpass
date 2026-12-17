/**
 * Mandatory fields service unit tests
 *
 * Mocks the request layer (undici) rather than the service, so the encoded
 * queries the service sends are part of what the tests verify.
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

import { request } from "undici";
import {
	getDictionaryMandatoryFields,
	getDataPolicyMandatoryFields,
	getMandatoryFields
} from "./mandatoryFields.js";

function createMockResponse(body: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

function calledUrl(index: number): string {
	return decodeURIComponent((request as Mock).mock.calls[index][0]);
}

describe("mandatoryFields", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("getDictionaryMandatoryFields", () => {
		it("maps dictionary records to mandatory fields", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					result: [
						{
							element: "short_description",
							column_label: "Short description",
							internal_type: "string",
							mandatory: "true",
							read_only: "false"
						}
					]
				})
			);

			const fields = await getDictionaryMandatoryFields("incident");

			expect(fields).toEqual([
				{
					field: "short_description",
					source: "dictionary",
					label: "Short description",
					type: "string"
				}
			]);
			const url = calledUrl(0);
			expect(url).toContain("/api/now/table/sys_dictionary");
			expect(url).toContain("sysparm_query=name=incident^mandatory=true");
			expect(url).toContain(
				"sysparm_fields=element,column_label,internal_type,mandatory,read_only"
			);
		});
	});

	describe("getDataPolicyMandatoryFields", () => {
		it("maps rule fields to the policy that applies them", async () => {
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [{ field: "assignment_group", sys_data_policy: "policy_1" }]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "true"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields).toEqual([
				{
					field: "assignment_group",
					source: "data_policy",
					policy: "Incident closure fields",
					applies_when: "state=7"
				}
			]);
			expect(calledUrl(1)).toContain("sysparm_query=sys_idINpolicy_1");
		});

		it("resolves a rule whose reference fields arrive as display objects", async () => {
			// Regression: the Table API returns reference fields as
			// `{ link, value }`, so the policy id must be unwrapped before it is
			// used in `sys_idIN`. Stringifying it produced `[object Object]` and
			// the follow-up query matched nothing.
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								field: { link: "https://test.service-now.com/api/now/table/sys_dictionary/x", value: "close_code" },
								sys_data_policy: {
									link: "https://test.service-now.com/api/now/table/sys_data_policy2/policy_1",
									value: "policy_1"
								}
							}
						]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "true"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields).toEqual([
				{
					field: "close_code",
					source: "data_policy",
					policy: "Incident closure fields",
					applies_when: "state=7"
				}
			]);
			expect(calledUrl(1)).toContain("sysparm_query=sys_idINpolicy_1");
			expect(calledUrl(1)).not.toContain("[object Object]");
		});

		it("skips a rule whose policy id is not usable instead of querying for it", async () => {
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{ field: "close_code", sys_data_policy: { link: "no-value" } },
							{ field: "close_notes", sys_data_policy: "policy_1" }
						]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "true"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields.map((field) => field.field)).toEqual(["close_notes"]);
			expect(request).toHaveBeenCalledTimes(2);
			expect(calledUrl(1)).toContain("sysparm_query=sys_idINpolicy_1");
		});

		it("looks up a shared policy once and applies it to both rules", async () => {
			const policy = {
				link: "https://test.service-now.com/api/now/table/sys_data_policy2/policy_1",
				value: "policy_1"
			};
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{ field: "close_code", sys_data_policy: policy },
							{ field: "close_notes", sys_data_policy: policy }
						]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "true"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(request).toHaveBeenCalledTimes(2);
			expect(calledUrl(1)).toContain("sysparm_query=sys_idINpolicy_1");
			expect(fields).toEqual([
				{
					field: "close_code",
					source: "data_policy",
					policy: "Incident closure fields",
					applies_when: "state=7"
				},
				{
					field: "close_notes",
					source: "data_policy",
					policy: "Incident closure fields",
					applies_when: "state=7"
				}
			]);
		});

		it("reports an unconditional policy as always applying", async () => {
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [{ field: "work_notes", sys_data_policy: "policy_1" }]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Always required",
								conditions: "",
								active: "true"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields[0].applies_when).toBe("always");
		});

		it("drops fields whose policy is inactive", async () => {
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [{ field: "assignment_group", sys_data_policy: "policy_1" }]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "false"
							}
						]
					})
				);

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields).toEqual([]);
		});

		it("issues only the rule query when no rules match", async () => {
			(request as Mock).mockResolvedValueOnce(createMockResponse({ result: [] }));

			const fields = await getDataPolicyMandatoryFields("incident");

			expect(fields).toEqual([]);
			expect(request).toHaveBeenCalledTimes(1);
			expect(calledUrl(0)).toContain("/api/now/table/sys_data_policy_rule");
		});
	});

	describe("getMandatoryFields", () => {
		it("composes the dictionary and data-policy lists", async () => {
			(request as Mock)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								element: "short_description",
								column_label: "Short description",
								internal_type: "string"
							}
						]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [{ field: "assignment_group", sys_data_policy: "policy_1" }]
					})
				)
				.mockResolvedValueOnce(
					createMockResponse({
						result: [
							{
								sys_id: "policy_1",
								short_description: "Incident closure fields",
								conditions: "state=7",
								active: "true"
							}
						]
					})
				);

			const result = await getMandatoryFields("incident");

			expect(result).toEqual({
				table: "incident",
				dictionary: [
					{
						field: "short_description",
						source: "dictionary",
						label: "Short description",
						type: "string"
					}
				],
				data_policy: [
					{
						field: "assignment_group",
						source: "data_policy",
						policy: "Incident closure fields",
						applies_when: "state=7"
					}
				]
			});
		});
	});
});
