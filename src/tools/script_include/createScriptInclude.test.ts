/**
 * createScriptInclude tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

// Mock services
vi.mock("../../services/index.js", () => ({
	createTableRecord: vi.fn(),
	createTableRecords: vi.fn()
}));

vi.mock("../../services/updateset/index.js", () => ({
	getCurrentUpdateSet: vi.fn()
}));

// Mock toolHelpers
vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, err) => (err ? { error: err } : { result: data }))
}));
vi.mock("@utils/scopeResolver.js", () => ({
	resolveScopeToSysId: vi.fn()
}));

// Mock templateResolver
vi.mock("./templateResolver.js", () => ({
	resolveScriptIncludeTemplate: vi.fn((template, name) => `template:${template}:${name}`)
}));

// Mock utils
vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

// Imports after mocks
import { createTableRecord, createTableRecords } from "../../services/index.js";
import { getCurrentUpdateSet } from "../../services/updateset/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { resolveScopeToSysId } from "@utils/scopeResolver.js";
import { resolveScriptIncludeTemplate } from "./templateResolver.js";
import {
	createScriptIncludeTool,
	handleCreateScriptInclude
} from "./createScriptInclude.js";

/** The createToolResponse mock above returns `{ result }` or `{ error }`; read it with that shape. */
type MockedToolResponse = { result?: any; error?: string };
function mocked(response: unknown): MockedToolResponse {
	return response as MockedToolResponse;
}

const mockServer = { elicitInput: vi.fn(), getClientInfo: vi.fn() };
let mockCtx: { server: any; clientCapabilities: Record<string, unknown> | undefined };

const mockCreatedRecord = {
	sys_id: "si_abc123",
	name: "MyHelper",
	script: "var MyHelper = Class.create();"
};

describe("createScriptInclude tool", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Default: no elicitation capability
		mockCtx = { server: mockServer, clientCapabilities: {} };
		// Default: scope does not resolve
		(resolveScopeToSysId as Mock).mockResolvedValue(undefined);
		// Default: no update set is selected
		(getCurrentUpdateSet as Mock).mockResolvedValue({ current: null, source: "none" });
	});

	describe("createScriptIncludeTool definition", () => {
		it('should have name "create_script_include"', () => {
			expect(createScriptIncludeTool.name).toBe("create_script_include");
		});

		it("should have a description", () => {
			expect(createScriptIncludeTool.description).toBeDefined();
			expect(createScriptIncludeTool.description!.length).toBeGreaterThan(0);
		});

		it('should require "name" field', () => {
			expect(createScriptIncludeTool.inputSchema.required).toContain("name");
		});

		it("should define expected properties", () => {
			const props = createScriptIncludeTool.inputSchema.properties as Record<string, any>;
			expect(props.name).toBeDefined();
			expect(props.script).toBeDefined();
			expect(props.description).toBeDefined();
			expect(props.client_callable).toBeDefined();
			expect(props.active).toBeDefined();
			expect(props.application_scope).toBeDefined();
		});

		it("should have a dry_run flag", () => {
			const props = createScriptIncludeTool.inputSchema.properties as Record<string, any>;
			expect(props.dry_run).toBeDefined();
			expect(props.dry_run.type).toBe("boolean");
		});
	});

	describe("handleCreateScriptInclude", () => {
		describe("with script provided", () => {
			it("should call createTableRecord with sys_script_include table", async () => {
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude(
					{ name: "MyHelper", script: "var MyHelper = Class.create();" },
					mockCtx
				);

				expect(createTableRecord).toHaveBeenCalledWith(
					"sys_script_include",
					expect.objectContaining({
						name: "MyHelper",
						script: "var MyHelper = Class.create();"
					}),
					expect.any(Object),
					false,
					undefined
				);
			});

			it("should return success response when createTableRecord succeeds", async () => {
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude(
					{ name: "MyHelper", script: "var MyHelper = Class.create();" },
					mockCtx
				);

				expect(createToolResponse).toHaveBeenCalledWith(
					expect.objectContaining({ success: true, script_include: mockCreatedRecord })
				);
			});

			describe("dry_run", () => {
				it("should not call any create service", async () => {
					(resolveScopeToSysId as Mock).mockResolvedValueOnce("scope_sys_id_123");

					await handleCreateScriptInclude(
						{
							name: "MyHelper",
							script: "var MyHelper = Class.create();",
							dry_run: true
						},
						mockCtx
					);

					expect(createTableRecord).not.toHaveBeenCalled();
					expect(createTableRecords).not.toHaveBeenCalled();
				});

				it("should report the payload that would be created", async () => {
					(resolveScopeToSysId as Mock).mockResolvedValueOnce("scope_sys_id_123");
					const script = "var MyHelper = Class.create();";

					const response = await handleCreateScriptInclude(
						{
							name: "MyHelper",
							script,
							application_scope: "x_12345_myapp",
							client_callable: true,
							active: false,
							dry_run: true
						},
						mockCtx
					);

					expect(mocked(response).result).toEqual({
						action: "dry_run",
						would: "create",
						table: "sys_script_include",
						payload: {
							name: "MyHelper",
							sys_scope: "scope_sys_id_123",
							script_length: script.length,
							client_callable: true,
							active: false
						},
						update_set: "unknown",
						note: "No record was created. Re-run without dry_run to apply. No update set is selected, so the script would not be captured."
					});
				});

				it("should name the update set the script would land in", async () => {
					(getCurrentUpdateSet as Mock).mockResolvedValueOnce({
						current: { sys_id: "set_1", name: "Acme Feature" },
						source: "preference"
					});

					const response = await handleCreateScriptInclude(
						{ name: "MyHelper", script: "var x = 1;", dry_run: true },
						mockCtx
					);

					expect(mocked(response).result.update_set).toBe("Acme Feature");
					expect(mocked(response).result.note).toBe(
						'No record was created. Re-run without dry_run to apply. The script would land in update set "Acme Feature".'
					);
				});

				it("should say the script would not be captured when no update set is selected", async () => {
					(getCurrentUpdateSet as Mock).mockResolvedValueOnce({
						current: null,
						source: "none"
					});

					const response = await handleCreateScriptInclude(
						{ name: "MyHelper", script: "var x = 1;", dry_run: true },
						mockCtx
					);

					expect(mocked(response).result.update_set).toBe("unknown");
					expect(mocked(response).result.note).toBe(
						"No record was created. Re-run without dry_run to apply. No update set is selected, so the script would not be captured."
					);
				});

				it("should still preview when the update set lookup fails", async () => {
					(getCurrentUpdateSet as Mock).mockRejectedValueOnce(new Error("no sys_user access"));

					const response = await handleCreateScriptInclude(
						{ name: "MyHelper", script: "var x = 1;", dry_run: true },
						mockCtx
					);

					expect(mocked(response).error).toBeUndefined();
					expect(mocked(response).result.update_set).toBe("unknown");
					expect(mocked(response).result.note).toBe(
						"No record was created. Re-run without dry_run to apply. The active update set could not be resolved."
					);
				});

				it("should measure the script that was supplied", async () => {
					(resolveScopeToSysId as Mock).mockResolvedValueOnce("scope_sys_id_123");
					const script = "a".repeat(1234);

					const response = await handleCreateScriptInclude(
						{ name: "MyHelper", script, dry_run: true },
						mockCtx
					);

					expect(mocked(response).result.payload.script_length).toBe(1234);
				});
			});
		});

		describe("with application_scope provided", () => {
			it("should call resolveScopeToSysId with the provided scope", async () => {
				(resolveScopeToSysId as Mock).mockResolvedValueOnce("scope_sys_id_123");
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude(
					{
						name: "MyHelper",
						script: "var MyHelper = Class.create();",
						application_scope: "x_12345_myapp"
					},
					mockCtx
				);

				expect(resolveScopeToSysId).toHaveBeenCalledWith("x_12345_myapp", undefined);
			});

			it("should include sysparm_transaction_scope in url_params when scope resolves", async () => {
				(resolveScopeToSysId as Mock).mockResolvedValueOnce("scope_sys_id_123");
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude(
					{
						name: "MyHelper",
						script: "var MyHelper = Class.create();",
						application_scope: "x_12345_myapp"
					},
					mockCtx
				);

				expect(createTableRecord).toHaveBeenCalledWith(
					"sys_script_include",
					expect.any(Object),
					expect.objectContaining({ sysparm_transaction_scope: "scope_sys_id_123" }),
					false,
					undefined
				);
			});

			it("should log warn and proceed without scope param when scope does not resolve", async () => {
				(resolveScopeToSysId as Mock).mockResolvedValueOnce(undefined);
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				const { logger } = await import("../../utils/index.js");

				await handleCreateScriptInclude(
					{
						name: "MyHelper",
						script: "var MyHelper = Class.create();",
						application_scope: "unknown_scope"
					},
					mockCtx
				);

				expect(logger.warn).toHaveBeenCalled();
				// url_params should not have sysparm_transaction_scope
				expect(createTableRecord).toHaveBeenCalledWith(
					"sys_script_include",
					expect.any(Object),
					expect.not.objectContaining({ sysparm_transaction_scope: expect.anything() }),
					false,
					undefined
				);
			});
		});

		describe("with no script and no elicitation capability", () => {
			it("should use basic_class template from resolveScriptIncludeTemplate", async () => {
				mockCtx.clientCapabilities = {};
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude({ name: "MyHelper" }, mockCtx);

				expect(resolveScriptIncludeTemplate).toHaveBeenCalledWith("basic_class", "MyHelper");
			});

			it("should set data.script from the resolved template", async () => {
				mockCtx.clientCapabilities = {};
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude({ name: "MyHelper" }, mockCtx);

				expect(createTableRecord).toHaveBeenCalledWith(
					"sys_script_include",
					expect.objectContaining({ script: "template:basic_class:MyHelper" }),
					expect.any(Object),
					false,
					undefined
				);
			});

			it("should still create a single record via createTableRecord", async () => {
				mockCtx.clientCapabilities = {};
				(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

				await handleCreateScriptInclude({ name: "MyHelper" }, mockCtx);

				expect(createTableRecord).toHaveBeenCalledTimes(1);
			});
		});

		describe("error handling", () => {
			it("should return error response when createTableRecord throws", async () => {
				(createTableRecord as Mock).mockRejectedValueOnce(
					new Error("Service unavailable")
				);

				await handleCreateScriptInclude(
					{ name: "MyHelper", script: "var MyHelper = Class.create();" },
					mockCtx
				);

				expect(createToolResponse).toHaveBeenCalledWith(null, "Service unavailable");
			});

			it("should return error response for non-Error throws", async () => {
				(createTableRecord as Mock).mockRejectedValueOnce("string error");

				await handleCreateScriptInclude(
					{ name: "MyHelper", script: "var MyHelper = Class.create();" },
					mockCtx
				);

				expect(createToolResponse).toHaveBeenCalledWith(null, "string error");
			});
		});
	});
});

describe("handleCreateScriptInclude (scope elicitation)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockCtx.clientCapabilities = { elicitation: { form: {} } };
		(resolveScopeToSysId as Mock).mockResolvedValue(undefined);
	});

	it("should elicit scope when application_scope is missing and client supports elicitation", async () => {
		mockServer.elicitInput.mockResolvedValueOnce({
			action: "accept",
			content: { scope: "x_9999_elicited" }
		});
		(resolveScopeToSysId as Mock).mockResolvedValueOnce("elicited_sys_id");
		(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

		await handleCreateScriptInclude({ name: "MyHelper", script: "var x = 1;" }, mockCtx);

		expect(mockServer.elicitInput).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringContaining("scope"),
				requestedSchema: expect.objectContaining({
					properties: expect.objectContaining({ scope: expect.any(Object) })
				})
			}),
			{ timeout: 120000 }
		);
		expect(resolveScopeToSysId).toHaveBeenCalledWith("x_9999_elicited", undefined);
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_script_include",
			expect.any(Object),
			expect.objectContaining({ sysparm_transaction_scope: "elicited_sys_id" }),
			false,
			undefined
		);
	});

	it("should default to global scope when accept carries no scope content", async () => {
		mockServer.elicitInput.mockResolvedValueOnce({ action: "accept", content: {} });
		(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

		await handleCreateScriptInclude({ name: "MyHelper", script: "var x = 1;" }, mockCtx);

		expect(resolveScopeToSysId).toHaveBeenCalledWith("global", undefined);
	});

	it.each([
		["reject", { action: "reject" }],
		["cancel", { action: "cancel" }],
		["unknown action", { action: "decline" }]
	])("should default to global scope on %s", async (_label, elicitationResult) => {
		mockServer.elicitInput.mockResolvedValueOnce(elicitationResult);
		(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

		await handleCreateScriptInclude({ name: "MyHelper", script: "var x = 1;" }, mockCtx);

		expect(resolveScopeToSysId).toHaveBeenCalledWith("global", undefined);
	});
});

describe("handleCreateScriptInclude (template selection via elicitation)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockCtx.clientCapabilities = { elicitation: { form: {} } };
		(resolveScopeToSysId as Mock).mockResolvedValue(undefined);
	});

	const baseArgs = { name: "MyHelper", application_scope: "x_12345_myapp" };

	it("should elicit template selection when script is empty and elicitation is supported", async () => {
		mockServer.elicitInput.mockResolvedValueOnce({
			action: "accept",
			content: { template: "constants" }
		});
		(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

		await handleCreateScriptInclude({ ...baseArgs }, mockCtx);

		expect(mockServer.elicitInput).toHaveBeenCalledWith(
			expect.objectContaining({
				message: "Select the template for the script include",
				requestedSchema: expect.objectContaining({
					required: ["template"],
					properties: expect.objectContaining({
						template: expect.objectContaining({
							enum: [
								"basic_script",
								"constants",
								"snc_override",
								"ajax_processor",
								"api_wrapper"
							]
						})
					})
				})
			})
		);
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_script_include",
			expect.objectContaining({ script: "template:constants:MyHelper" }),
			expect.any(Object),
			false,
			undefined
		);
		expect(createTableRecords).not.toHaveBeenCalled();
	});

	it("should create util + SNC override pair when snc_override template selected", async () => {
		mockServer.elicitInput.mockResolvedValueOnce({
			action: "accept",
			content: { template: "snc_override" }
		});
		(createTableRecords as Mock).mockResolvedValueOnce([
			{ sys_id: "rec_util" },
			{ sys_id: "rec_snc" }
		]);

		await handleCreateScriptInclude({ ...baseArgs }, mockCtx);

		expect(createTableRecords).toHaveBeenCalledTimes(1);
		const [, records] = (createTableRecords as Mock).mock.calls[0];
		expect(records).toHaveLength(2);
		expect(records[0]).toMatchObject({
			name: "MyHelper",
			script: "template:override_util:MyHelper",
			description: expect.stringContaining("Exposed script include MyHelper")
		});
		expect(records[1]).toMatchObject({
			name: "MyHelperSNC",
			script: "template:override_util_snc:MyHelper",
			sys_policy: "read",
			description: expect.stringContaining("Customers should NOT modify this script")
		});
		expect(createTableRecord).not.toHaveBeenCalled();
	});

	it("should return error response when accept carries no template", async () => {
		mockServer.elicitInput.mockResolvedValueOnce({ action: "accept", content: {} });

		await handleCreateScriptInclude({ ...baseArgs }, mockCtx);

		expect(createToolResponse).toHaveBeenCalledWith(null, "No template selected");
		expect(createTableRecord).not.toHaveBeenCalled();
		expect(createTableRecords).not.toHaveBeenCalled();
	});

	it.each([
		["reject", { action: "reject" }],
		["cancel", { action: "cancel" }],
		["unknown action", { action: "decline" }]
	])("should fall back to basic_class template on %s", async (_label, elicitationResult) => {
		mockServer.elicitInput.mockResolvedValueOnce(elicitationResult);
		(createTableRecord as Mock).mockResolvedValueOnce(mockCreatedRecord);

		await handleCreateScriptInclude({ ...baseArgs }, mockCtx);

		expect(resolveScriptIncludeTemplate).toHaveBeenCalledWith("basic_class", "MyHelper");
		expect(createTableRecord).toHaveBeenCalledWith(
			"sys_script_include",
			expect.objectContaining({ script: "template:basic_class:MyHelper" }),
			expect.any(Object),
			false,
			undefined
		);
	});
});
