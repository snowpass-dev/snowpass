/**
 * The tool registry through the real MCP interface: `createServer()` and the
 * SDK client, linked by an in-memory transport. Only the ServiceNow table read
 * is stubbed, so the one full call never leaves the process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
	Client,
	InMemoryTransport,
	type CallToolResult,
	type ClientCapabilities,
	type CreateMessageRequest,
	type ElicitRequest,
	type ElicitResult
} from "@modelcontextprotocol/client";
import type { Server } from "@modelcontextprotocol/server";

const {
	getTableRecords,
	getTableRecord,
	createTableRecord,
	createTableRecords
} = vi.hoisted(() => ({
	getTableRecords: vi.fn(),
	getTableRecord: vi.fn(),
	createTableRecord: vi.fn(),
	createTableRecords: vi.fn()
}));
vi.mock("../services/table/tableGet.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../services/table/tableGet.js")>()),
	getTableRecords,
	getTableRecord
}));
// Schema lookups used by the query and write checks: no columns means the
// checks are skipped, and nothing reaches the network.
vi.mock("../services/table/tableMetadata.js", () => ({
	getTableMetadata: vi.fn(async () => ({ result: { columns: {} } }))
}));
vi.mock("../services/table/tablePost.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../services/table/tablePost.js")>()),
	createTableRecord,
	createTableRecords
}));

import { createServer } from "./index.js";
import { resetToolsetsCache, TOOLSETS } from "../toolsets/index.js";
import { assertJsonResponse } from "../utils/jsonRequest.js";
import { logger } from "../utils/logger.js";
import { MCPTelemetryService } from "../services/telemetry/index.js";
import type { Dispatcher } from "undici";

const clients: Client[] = [];
const servers: Server[] = [];

async function connect(
	toolsets: string,
	capabilities: ClientCapabilities = {},
	configure?: (client: Client) => void
) {
	vi.stubEnv("SNOWPASS_TOOLSETS", toolsets);
	resetToolsetsCache();

	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const server = createServer();
	servers.push(server);
	await server.connect(serverTransport);
	const client = new Client({ name: "registry-test", version: "1.0.0" }, { capabilities });
	clients.push(client);
	configure?.(client);
	await client.connect(clientTransport);
	return client;
}

function toolNamesOf(toolsetId: string): string[] {
	const toolset = TOOLSETS.find((t) => t.id === toolsetId)!;
	return toolset.tools.map((t) => t.definition.name);
}

function text(result: CallToolResult): string {
	const item = result.content[0];
	expect(item?.type).toBe("text");
	if (item?.type !== "text") throw new Error("Expected text tool content");
	return item.text;
}


beforeEach(() => {
	vi.spyOn(MCPTelemetryService, "getInstance").mockReturnValue(null);
});

afterEach(async () => {
	try {
		await Promise.all(clients.splice(0).map((client) => client.close()));
	} finally {
		try {
			await Promise.all(servers.splice(0).map((server) => server.close()));
		} finally {
			vi.unstubAllEnvs();
			resetToolsetsCache();
			vi.restoreAllMocks();
			vi.resetAllMocks();
		}
	}
});

describe("tools over the MCP interface", () => {
	it("lists only the toolsets enabled by SNOWPASS_TOOLSETS", async () => {
		const client = await connect("table,scripting");

		const { tools } = await client.listTools();

		expect(tools.map((t) => t.name)).toEqual([
			...toolNamesOf("table"),
			...toolNamesOf("scripting")
		]);
	});

	it("lists the same tools whether or not the client can sample (no sampling-dependent tools remain)", async () => {
		const plain = await connect("table");
		const sampling = await connect("table", { sampling: {} });

		const plainNames = (await plain.listTools()).tools.map((t) => t.name);
		const samplingNames = (await sampling.listTools()).tools.map((t) => t.name);

		expect(samplingNames).toEqual(plainNames);
	});

	it("tells a disabled tool apart from an unknown one", async () => {
		const client = await connect("table");

		const disabled = await client.callTool({ name: "get_sp_pages", arguments: {} });
		const unknown = await client.callTool({ name: "no_such_tool", arguments: {} });

		expect(disabled.isError).toBe(true);
		expect(text(disabled)).toBe(
			'Error: Tool "get_sp_pages" belongs to a disabled toolset (service_portal), enable it via SNOWPASS_TOOLSETS'
		);
		expect(unknown.isError).toBe(true);
		expect(text(unknown)).toBe("Error: Unknown tool: no_such_tool");
	});

	it("runs a call end to end through the tool's handler", async () => {
		getTableRecords.mockResolvedValue([{ sys_id: "abc", number: "INC0001" }]);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident", limit: 1 }
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecords).toHaveBeenCalledWith(
			"incident",
			expect.objectContaining({ sysparm_limit: "1" }),
			true,
			undefined
		);
		expect(text(result)).toContain("INC0001");
	});

	it("forwards normalized fields and instanceUrl on the direct record path, preferring sys_id", async () => {
		const record = { sys_id: "record-abc", number: "INC0002", state: "2" };
		getTableRecord.mockResolvedValue(record);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_record",
			arguments: {
				table: "incident",
				sys_id: "record-abc",
				name: "ignored-name",
				fields: " number, ,state, ",
				instanceUrl: "https://named-instance.service-now.com"
			}
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecord).toHaveBeenCalledExactlyOnceWith(
			"incident",
			"record-abc",
			{ sysparm_fields: "number,state" },
			false,
			"https://named-instance.service-now.com"
		);
		expect(getTableRecords).not.toHaveBeenCalled();
		expect(JSON.parse(text(result))).toEqual(record);
	});

	it("forwards normalized fields and instanceUrl on the name lookup path", async () => {
		const records = [{ sys_id: "include-abc", name: "InterfaceHelper" }];
		getTableRecords.mockResolvedValue({ result: records, headers: {} });
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_record",
			arguments: {
				table: "sys_script_include",
				name: "InterfaceHelper",
				fields: " sys_id, ,name, ",
				instanceUrl: "https://named-instance.service-now.com"
			}
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
			"sys_script_include",
			{
				sysparm_query: "name=InterfaceHelper",
				sysparm_limit: "1",
				sysparm_fields: "sys_id,name"
			},
			true,
			"https://named-instance.service-now.com"
		);
		expect(getTableRecord).not.toHaveBeenCalled();
		expect(JSON.parse(text(result))).toEqual(records);
	});

	it("omits an all-blank field selection and defaults to the configured instance", async () => {
		getTableRecord.mockResolvedValue({ sys_id: "record-abc" });
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_record",
			arguments: { table: "incident", sys_id: "record-abc", fields: " , , " }
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecord).toHaveBeenCalledExactlyOnceWith(
			"incident",
			"record-abc",
			undefined,
			false,
			undefined
		);
	});

	it("returns identifier validation without performing a table read", async () => {
		const client = await connect("table");
		const result = await client.callTool({
			name: "get_table_record",
			arguments: { table: "incident" }
		});

		expect(text(result)).toBe(
			"Error: Must provide either sys_id or name to identify the record"
		);
		expect(getTableRecord).not.toHaveBeenCalled();
		expect(getTableRecords).not.toHaveBeenCalled();
	});

	it("forwards pagination, ordering, fields and instanceUrl with the canonical full-page envelope", async () => {
		const records = [{ number: "INC0002" }, { number: "INC0003" }];
		getTableRecords.mockResolvedValue(records);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: {
				table: "incident",
				limit: 2,
				offset: 7,
				query: "active=true",
				order_by: " sys_updated_on ",
				order_dir: "desc",
				fields: " number, ,state, ",
				instanceUrl: "https://named-instance.service-now.com"
			}
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
			"incident",
			{
				sysparm_limit: "2",
				sysparm_offset: "7",
				sysparm_query: "active=true^ORDERBYDESCsys_updated_on^ORDERBYsys_id",
				sysparm_fields: "number,state"
			},
			true,
			"https://named-instance.service-now.com"
		);
		expect(JSON.parse(text(result))).toEqual({
			records,
			meta: { returned: 2, offset: 7, limit: 2, hasMore: true, nextOffset: 9 }
		});
	});

	it("clamps oversized limits and negative offsets and exposes the notes in a short-page envelope", async () => {
		getTableRecords.mockResolvedValue([{ number: "INC0002" }]);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident", limit: 500, offset: -5 }
		});

		expect(result.isError).toBeFalsy();
		expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
			"incident",
			{ sysparm_limit: "100", sysparm_offset: "0", sysparm_query: "ORDERBYsys_id" },
			true,
			undefined
		);
		expect(JSON.parse(text(result))).toEqual({
			records: [{ number: "INC0002" }],
			meta: {
				returned: 1,
				offset: 0,
				limit: 100,
				hasMore: false,
				nextOffset: null,
				notes: ["offset -5 clamped to 0.", "limit 500 clamped to the maximum of 100."]
			}
		});
	});

	it("returns the empty default page without inventing a total or next offset", async () => {
		getTableRecords.mockResolvedValue([]);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident" }
		});

		expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
			"incident",
			{ sysparm_limit: "20", sysparm_offset: "0", sysparm_query: "ORDERBYsys_id" },
			true,
			undefined
		);
		expect(JSON.parse(text(result))).toEqual({
			records: [],
			meta: { returned: 0, offset: 0, limit: 20, hasMore: false, nextOffset: null }
		});
	});

	it("keeps nextOffset aligned with records retained by the response-size guard", async () => {
		getTableRecords.mockResolvedValue(
			Array.from({ length: 4 }, (_, index) => ({
				sys_id: `record-${index}`,
				description: "x".repeat(12000)
			}))
		);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident", limit: 4, offset: 10 }
		});

		const envelope = JSON.parse(text(result));
		expect(result.isError).toBeFalsy();
		expect(envelope.records.map((record: { sys_id: string }) => record.sys_id)).toEqual([
			"record-0",
			"record-1"
		]);
		expect(envelope.meta).toMatchObject({
			returned: 2,
			offset: 10,
			limit: 4,
			hasMore: true,
			nextOffset: 12
		});
		expect(envelope.meta.notes.join(" ")).toContain(
			"Re-query with a `fields` selection or a smaller `limit`"
		);
		expect(Buffer.byteLength(text(result), "utf8")).toBeLessThanOrEqual(30 * 1024);
	});

	it.each(["get_table_record", "get_table_data"])(
		"surfaces a safe non_json_response from %s without HTML or redirect secrets",
		async (name) => {
			const dump = vi.fn().mockResolvedValue(undefined);
			const response = {
				statusCode: 302,
				headers: {
					"content-type": "text/html",
					location:
						"https://idp.example/login.do?SAMLRequest=redirect-secret&RelayState=cookie-secret",
					"set-cookie": "session=header-secret"
				},
				body: { dump, text: vi.fn().mockResolvedValue("<html>body-secret</html>") }
			} as unknown as Dispatcher.ResponseData;
			const read = name === "get_table_record" ? getTableRecord : getTableRecords;
			read.mockImplementationOnce(() =>
				assertJsonResponse(
					response,
					"https://named-instance.service-now.com/api/now/table/incident?token=request-secret"
				)
			);
			const client = await connect("table");

			const result = await client.callTool({
				name,
				arguments: {
					table: "incident",
					sys_id: "record-abc",
					instanceUrl: "https://named-instance.service-now.com"
				}
			});

			expect(result.isError).toBe(true);
			expect(text(result)).toContain("Error: non_json_response (auth_redirect)");
			expect(text(result)).toContain(
				"https://named-instance.service-now.com answered HTTP 302 redirecting to https://idp.example/login.do"
			);
			expect(text(result)).not.toMatch(
				/secret|SAMLRequest|RelayState|set-cookie|<html>|\n\s+at /
			);
			expect(dump).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith("Tool execution failed", {
				tool: name,
				error: text(result).slice("Error: ".length)
			});
		}
	);

	it("returns a tool error rather than a protocol failure for rejected table IO", async () => {
		getTableRecords.mockRejectedValue(
			new Error("ServiceNow API error: 403 - Permission denied")
		);
		const client = await connect("table");

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident" }
		});

		expect(result.isError).toBe(true);
		expect(text(result)).toBe("Error: ServiceNow API error: 403 - Permission denied");
		expect(logger.error).toHaveBeenCalledWith("Tool execution failed", {
			tool: "get_table_data",
			error: "ServiceNow API error: 403 - Permission denied"
		});
	});
});

describe("sampling over the MCP interface", () => {
	it("does not request sampling when an ordinary tool is called by a sampling client", async () => {
		getTableRecords.mockResolvedValue([]);
		const sample = vi.fn();
		const client = await connect("table", { sampling: {} }, (session) =>
			session.setRequestHandler("sampling/createMessage", sample)
		);

		const result = await client.callTool({
			name: "get_table_data",
			arguments: { table: "incident" }
		});

		expect(result.isError).toBeFalsy();
		expect(sample).not.toHaveBeenCalled();
		expect(getTableRecords).toHaveBeenCalledTimes(1);
	});
});

describe("elicitation over the MCP interface", () => {
	it.each(["accept", "decline", "cancel"] as const)(
		"handles %s for scope and template using actual form elicitation",
		async (action) => {
			getTableRecords.mockResolvedValue([
				{
					sys_id: "scope-sys-id",
					scope: action === "accept" ? "x_interface" : "global",
					name: "Interface scope"
				}
			]);
			const created = { sys_id: "include-abc", name: "InterfaceHelper" };
			createTableRecord.mockResolvedValue(created);
			const elicit = vi.fn(async (request: ElicitRequest): Promise<ElicitResult> => {
				if (action !== "accept") return { action };
				if (
					"requestedSchema" in request.params &&
					"scope" in request.params.requestedSchema.properties
				) {
					return { action, content: { scope: "x_interface" } };
				}
				return { action, content: { template: "api_wrapper" } };
			});
			const client = await connect(
				"script_include",
				{ elicitation: { form: {} } },
				(session) => session.setRequestHandler("elicitation/create", elicit)
			);

			const result = await client.callTool({
				name: "create_script_include",
				arguments: {
					name: "InterfaceHelper",
					instanceUrl: "https://named-instance.service-now.com"
				}
			});

			expect(result.isError, text(result)).toBeFalsy();
			expect(elicit).toHaveBeenCalledTimes(2);
			expect(elicit.mock.calls[0][0]).toMatchObject({
				method: "elicitation/create",
				params: {
					mode: "form",
					message: "[Optional] Enter the scope name, id or sys_id",
					requestedSchema: { type: "object", properties: { scope: { type: "string" } } }
				}
			});
			expect(elicit.mock.calls[1][0]).toMatchObject({
				method: "elicitation/create",
				params: {
					mode: "form",
					message: "Select the template for the script include",
					requestedSchema: {
						type: "object",
						properties: {
							template: {
								type: "string",
								enum: [
									"basic_script",
									"constants",
									"snc_override",
									"ajax_processor",
									"api_wrapper"
								],
								enumNames: [
									"Basic Script",
									"Constants",
									"SNC Override",
									"Ajax Processor",
									"API Wrapper"
								]
							}
						},
						required: ["template"]
					}
				}
			});
			expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
				"sys_scope",
				{
					sysparm_query: `scope=${action === "accept" ? "x_interface" : "global"}`,
					sysparm_fields: "sys_id,scope,name",
					sysparm_limit: "1"
				},
				false,
				"https://named-instance.service-now.com"
			);
			expect(createTableRecord).toHaveBeenCalledExactlyOnceWith(
				"sys_script_include",
				{
					name: "InterfaceHelper",
					script: expect.stringContaining(
						action === "accept" ? "sn_ws.RESTMessageV2" : "utilityFunction"
					),
					description: "",
					client_callable: false,
					active: true
				},
				{ sysparm_transaction_scope: "scope-sys-id" },
				false,
				"https://named-instance.service-now.com"
			);
			expect(createTableRecords).not.toHaveBeenCalled();
			expect(JSON.parse(text(result))).toEqual({ success: true, script_include: created });
		}
	);

	it.each([
		{ label: "absent", capabilities: {} },
		{ label: "URL-only", capabilities: { elicitation: { url: {} } } }
	])(
		"uses the global basic-template fallback for $label form capability",
		async ({ capabilities }) => {
			getTableRecords.mockResolvedValue([
				{ sys_id: "global-scope-id", scope: "global", name: "Global" }
			]);
			createTableRecord.mockResolvedValue({ sys_id: "include-abc", name: "InterfaceHelper" });
			const elicit = vi.fn(async (): Promise<ElicitResult> => ({ action: "decline" }));
			const client = await connect("script_include", capabilities, (session) => {
				if (capabilities.elicitation)
					session.setRequestHandler("elicitation/create", elicit);
			});

			const result = await client.callTool({
				name: "create_script_include",
				arguments: { name: "InterfaceHelper" }
			});

			expect(result.isError, text(result)).toBeFalsy();
			expect(elicit).not.toHaveBeenCalled();
			expect(getTableRecords).toHaveBeenCalledExactlyOnceWith(
				"sys_scope",
				{
					sysparm_query: "scope=global",
					sysparm_fields: "sys_id,scope,name",
					sysparm_limit: "1"
				},
				false,
				undefined
			);
			expect(createTableRecord).toHaveBeenCalledExactlyOnceWith(
				"sys_script_include",
				{
					name: "InterfaceHelper",
					script: expect.stringContaining("utilityFunction"),
					description: "",
					client_callable: false,
					active: true
				},
				{ sysparm_transaction_scope: "global-scope-id" },
				false,
				undefined
			);
			expect(createTableRecords).not.toHaveBeenCalled();
		}
	);

	it("does not attempt template form elicitation for a URL-only client with an explicit scope", async () => {
		getTableRecords.mockResolvedValue([
			{ sys_id: "global-scope-id", scope: "global", name: "Global" }
		]);
		createTableRecord.mockResolvedValue({ sys_id: "include-abc", name: "InterfaceHelper" });
		const elicit = vi.fn(async (): Promise<ElicitResult> => ({ action: "decline" }));
		const client = await connect("script_include", { elicitation: { url: {} } }, (session) =>
			session.setRequestHandler("elicitation/create", elicit)
		);

		const result = await client.callTool({
			name: "create_script_include",
			arguments: { name: "InterfaceHelper", application_scope: "global" }
		});

		expect(result.isError, text(result)).toBeFalsy();
		expect(elicit).not.toHaveBeenCalled();
		expect(getTableRecords).toHaveBeenCalledTimes(1);
		expect(createTableRecord).toHaveBeenCalledExactlyOnceWith(
			"sys_script_include",
			{
				name: "InterfaceHelper",
				script: expect.stringContaining("utilityFunction"),
				description: "",
				client_callable: false,
				active: true
			},
			{ sysparm_transaction_scope: "global-scope-id" },
			false,
			undefined
		);
		expect(createTableRecords).not.toHaveBeenCalled();
	});

	it("treats a legacy bare elicitation declaration as form support after SDK normalization", async () => {
		getTableRecords.mockResolvedValue([
			{ sys_id: "global-scope-id", scope: "global", name: "Global" }
		]);
		createTableRecord.mockResolvedValue({ sys_id: "include-abc", name: "InterfaceHelper" });
		const elicit = vi.fn(async (): Promise<ElicitResult> => ({ action: "decline" }));
		const client = await connect("script_include", { elicitation: {} }, (session) =>
			session.setRequestHandler("elicitation/create", elicit)
		);

		const result = await client.callTool({
			name: "create_script_include",
			arguments: { name: "InterfaceHelper" }
		});

		expect(result.isError, text(result)).toBeFalsy();
		expect(elicit).toHaveBeenCalledTimes(2);
		expect(createTableRecord).toHaveBeenCalledTimes(1);
	});

	it("creates the override pair selected from the form's declared template choices", async () => {
		getTableRecords.mockResolvedValue([
			{ sys_id: "global-scope-id", scope: "global", name: "Global" }
		]);
		const created = [
			{ sys_id: "include-abc", name: "InterfaceHelper" },
			{ sys_id: "include-snc", name: "InterfaceHelperSNC" }
		];
		createTableRecords.mockResolvedValue(created);
		const elicit = vi.fn(
			async (): Promise<ElicitResult> => ({
				action: "accept",
				content: { template: "snc_override" }
			})
		);
		const client = await connect("script_include", { elicitation: { form: {} } }, (session) =>
			session.setRequestHandler("elicitation/create", elicit)
		);

		const result = await client.callTool({
			name: "create_script_include",
			arguments: {
				name: "InterfaceHelper",
				application_scope: "global",
				instanceUrl: "https://named-instance.service-now.com"
			}
		});

		expect(result.isError, text(result)).toBeFalsy();
		expect(elicit).toHaveBeenCalledTimes(1);
		expect(createTableRecords).toHaveBeenCalledExactlyOnceWith(
			"sys_script_include",
			[
				expect.objectContaining({
					name: "InterfaceHelper",
					script: expect.stringContaining("Object.extendsObject")
				}),
				expect.objectContaining({
					name: "InterfaceHelperSNC",
					sys_policy: "read",
					script: expect.stringContaining("Class.create()")
				})
			],
			{ sysparm_transaction_scope: "global-scope-id" },
			false,
			"https://named-instance.service-now.com"
		);
		expect(createTableRecord).not.toHaveBeenCalled();
		expect(JSON.parse(text(result))).toEqual({ success: true, script_include: created });
	});
});
