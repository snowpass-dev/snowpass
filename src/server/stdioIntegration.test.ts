import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const packageVersion = (require("../../package.json") as { version: string }).version;
const fixturePath = join(projectRoot, "tests/helpers/stdioFixture.ts");
const BASELINE_TOOLSETS: Record<string, string[]> = {
	table: [
		"get_table_metadata",
		"get_table_structure_from_data",
		"get_table_fields",
		"get_table_data",
		"get_table_record",
		"get_table_record_count",
		"create_table_record",
		"update_table_record",
		"create_table",
		"create_field",
		"get_mandatory_fields",
		"validate_query",
		"delete_table_record",
		"delete_table_records"
	],
	security: ["get_table_acls", "get_security_info", "create_table_acl"],
	attachment: ["upload_attachment", "batch_upload_attachments", "get_attachment_metadata"],
	application: ["create_application", "get_template_status", "app_creator_table_operations"],
	script_include: ["create_script_include"],
	instance: [
		"list_instances",
		"get_instance_info",
		"reauthenticate_instance",
		"pair_browser_extension",
		"search_instance_apps",
		"compare_instance_data",
		"get_me",
		"get_user"
	],
	service_portal: [
		"get_sp_widgets",
		"get_sp_widget",
		"create_sp_widget",
		"update_sp_widget",
		"delete_sp_widget",
		"get_sp_pages",
		"get_sp_page",
		"create_sp_page",
		"update_sp_page",
		"delete_sp_page",
		"add_widget_to_page",
		"remove_widget_from_page",
		"update_widget_instance",
		"deactivate_widget_instance",
		"get_page_layout"
	],
	scripting: ["execute_background_script"],
	debugging: [
		"get_system_logs",
		"get_transaction_logs",
		"get_ecc_queue",
		"get_email_log",
		"get_scheduled_jobs"
	],
	update_set: [
		"get_current_update_set",
		"list_update_sets",
		"create_update_set",
		"switch_update_set",
		"complete_update_set",
		"preview_update_set"
	]
};
const BASELINE_PROMPTS = [
	{
		name: "arb_doc_generator",
		description:
			"Generates a table relationship diagram (mermaid ER diagram plus relationship table) for a set of ServiceNow tables, e.g. for an architecture review document",
		uri: "prompt://servicenow-mcp/arb/doc_generator",
		resourceName: "Table Relationship Diagram Generator",
		sha256: "09b99ba909166303858b7870a52b0213b3c708e7ff4ce5581d2e2c4005fdca44",
		length: 4126,
		marker: "# Table Relationship Diagram Generator"
	},
	{
		name: "story_generator",
		description: "Generates story details for rm_story table in ServiceNow",
		uri: "prompt://servicenow-mcp/story/story_generator",
		resourceName: "Story Generator",
		sha256: "c630364820412e5e77cf6a3a993ecc76c734e8a4ff917f8e7117659905cc831f",
		length: 3297,
		marker: "<h4>Outcome/Behavior:</h4>"
	}
];

type Capabilities = NonNullable<ConstructorParameters<typeof Client>[1]>["capabilities"];
interface Session {
	client: Client;
	transport: StdioClientTransport;
	directory: string;
	errors: Error[];
	stderr: () => string;
	closed: boolean;
}
interface ApiRequest {
	method: string;
	url: URL;
	authorization: string | undefined;
	data: Record<string, unknown> | undefined;
}
interface FakeApi {
	url: string;
	requests: ApiRequest[];
	close: () => Promise<void>;
}
const sessions: Session[] = [];
const apis: FakeApi[] = [];

async function startSession(
	options: {
		toolsets?: string;
		capabilities?: Capabilities;
		apiUrl?: string;
		entrypoint?: boolean;
		configure?: (client: Client) => void;
	} = {}
): Promise<Session> {
	const directory = await mkdtemp(join(tmpdir(), "servicenow-stdio-"));
	// An empty .env of its own: the child never reads a real user config file.
	const envFile = join(directory, "servicenow-mcp.env");
	await writeFile(envFile, "");
	const baseUrl = options.apiUrl || "http://127.0.0.1:1";
	const env: Record<string, string> = {
		HOME: directory,
		USERPROFILE: directory,
		APPDATA: directory,
		XDG_CONFIG_HOME: directory,
		SNC_ENV_FILE: envFile,
		XDG_STATE_HOME: directory,
		NODE_ENV: "test",
		LOG_LEVEL: "error",
		TSX_TSCONFIG_PATH: join(projectRoot, "tsconfig.json"),
		SNC_BASE_URL: baseUrl,
		SNC_AUTH_TYPE: "basic",
		SNC_USER: "stdio-fixture",
		SNC_PASS: "local-only",
		// Never auto-start a real companion from a test child process.
		SNC_COMPANION_AUTOSTART: "false"
	};
	if (options.toolsets !== undefined) env.SNC_TOOLSETS = options.toolsets;
	const client = new Client(
		{ name: "stdio-integration", version: "1.0.0" },
		{ capabilities: options.capabilities || {} }
	);
	options.configure?.(client);
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [
			"--import",
			pathToFileURL(require.resolve("tsx")).href,
			options.entrypoint ? join(projectRoot, "src/index.ts") : fixturePath
		],
		cwd: directory,
		env,
		stderr: "pipe"
	});
	const errors: Error[] = [];
	let stderr = "";
	client.onerror = (error) => errors.push(error);
	transport.stderr?.on("data", (chunk: Buffer) => {
		stderr += chunk.toString();
	});
	const session: Session = {
		client,
		transport,
		directory,
		errors,
		stderr: () => stderr,
		closed: false
	};
	sessions.push(session);
	try {
		await client.connect(transport, { timeout: 10000 });
	} catch (error) {
		throw new Error(`Stdio handshake failed: ${String(error)}\n${stderr}`, { cause: error });
	}
	return session;
}

async function closeSession(session: Session): Promise<void> {
	if (session.closed) return;
	session.closed = true;
	const pid = session.transport.pid;
	await session.client.close();
	if (pid) {
		await expect
			.poll(
				() => {
					try {
						process.kill(pid, 0);
						return false;
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
						throw error;
					}
				},
				{ timeout: 3000 }
			)
			.toBe(true);
	}
}

async function startFakeApi(): Promise<FakeApi> {
	const requests: ApiRequest[] = [];
	const server = createHttpServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = Buffer.concat(chunks).toString();
		const data = body ? (JSON.parse(body) as Record<string, unknown>) : undefined;
		const url = new URL(request.url || "/", "http://127.0.0.1");
		requests.push({
			method: request.method || "",
			url,
			authorization: request.headers.authorization,
			data
		});
		response.setHeader("Content-Type", "application/json");
		if (request.method === "GET" && url.pathname === "/api/now/table/sys_scope") {
			const scoped = url.searchParams.get("sysparm_query") === "scope=x_fixture";
			response.end(
				JSON.stringify({
					result: [
						{
							sys_id: scoped
								? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
								: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
							scope: scoped ? "x_fixture" : "global",
							name: scoped ? "Fixture" : "Global"
						}
					]
				})
			);
		} else if (
			request.method === "POST" &&
			url.pathname === "/api/now/table/sys_script_include"
		) {
			response.statusCode = 201;
			response.end(
				JSON.stringify({ result: { ...data, sys_id: "cccccccccccccccccccccccccccccccc" } })
			);
		} else {
			response.statusCode = 500;
			response.end(JSON.stringify({ error: { message: "Unexpected fixture request" } }));
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No loopback API address");
	const api = {
		url: `http://127.0.0.1:${address.port}`,
		requests,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve()))
			);
		}
	};
	apis.push(api);
	return api;
}

function textOf(result: { content: unknown }): string {
	expect(Array.isArray(result.content)).toBe(true);
	const content = result.content as Array<{ type: string; text?: string }>;
	expect(content).toHaveLength(1);
	expect(content[0].type).toBe("text");
	expect(typeof content[0].text).toBe("string");
	return content[0].text!;
}

async function toolNames(client: Client): Promise<string[]> {
	const { tools } = await client.listTools();
	for (const tool of tools) {
		expect(tool.inputSchema.type).toBe("object");
		expect(tool.description).toEqual(expect.any(String));
	}
	return tools.map((tool) => tool.name).sort();
}

function namesFor(ids: string[]): string[] {
	return ids.flatMap((id) => BASELINE_TOOLSETS[id]).sort();
}

afterEach(async () => {
	const currentSessions = sessions.splice(0);
	const currentApis = apis.splice(0);
	try {
		await Promise.all(currentSessions.map(closeSession));
	} finally {
		await Promise.all(currentApis.map((api) => api.close()));
		await Promise.all(
			currentSessions.map((session) =>
				rm(session.directory, { recursive: true, force: true })
			)
		);
	}
	for (const session of currentSessions) expect(session.errors, session.stderr()).toEqual([]);
}, 15000);

describe("public stdio contracts", () => {
	it.each([
		["all", Object.keys(BASELINE_TOOLSETS)],
		[undefined, Object.keys(BASELINE_TOOLSETS)],
		["default", Object.keys(BASELINE_TOOLSETS)],
		[
			"dev",
			["table", "security", "attachment", "application", "script_include", "service_portal"]
		],
		["browser", ["instance"]],
		["table,script_include,not_a_toolset", ["table", "script_include"]],
		["not_a_toolset", Object.keys(BASELINE_TOOLSETS)]
	] as Array<[string | undefined, string[]]>)(
		"lists baseline tools with SNC_TOOLSETS=%s",
		async (toolsets, ids) => {
			const { client } = await startSession({ toolsets });
			expect(await toolNames(client)).toEqual(namesFor(ids));
		},
		15000
	);

	it("advertises implementation and capabilities through the initialize handshake", async () => {
		const { client } = await startSession({ toolsets: "table" });
		expect(client.getServerVersion()).toMatchObject({
			name: "servicenow-mcp",
			version: packageVersion,
			description: "MCP server for ServiceNow integration",
			websiteUrl: "https://github.com/yadav-prakhar/servicenow-mcp"
		});
		expect(client.getServerCapabilities()).toEqual({
			tools: { listChanged: true },
			prompts: { listChanged: true },
			resources: { listChanged: true }
		});
		const { tools } = await client.listTools();
		expect(tools.find((tool) => tool.name === "get_table_data")?.inputSchema).toMatchObject({
			type: "object",
			required: ["table"],
			properties: {
				table: { type: "string" },
				limit: { type: "number", default: 20 },
				offset: { type: "number", default: 0 },
				order_dir: { type: "string", enum: ["asc", "desc"], default: "asc" },
				instanceUrl: { type: "string" }
			}
		});
	});

	it("returns tool errors for unknown and disabled tools without contacting ServiceNow", async () => {
		const api = await startFakeApi();
		const { client } = await startSession({ toolsets: "table", apiUrl: api.url });
		const unknown = await client.callTool({ name: "not_a_real_tool", arguments: {} });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toBe("Error: Unknown tool: not_a_real_tool");
		const disabled = await client.callTool({
			name: "create_script_include",
			arguments: { name: "NeverCreated" }
		});
		expect(disabled.isError).toBe(true);
		expect(textOf(disabled)).toMatch(/disabled toolset.*SNC_TOOLSETS/);
		expect(textOf(disabled)).toContain("script_include");
		expect(api.requests).toEqual([]);
	});

	it("lists the same complete tool contract whether or not sampling is declared", async () => {
		const [withSampling, withoutSampling] = await Promise.all([
			startSession({ toolsets: "all", capabilities: { sampling: {} } }),
			startSession({ toolsets: "all" })
		]);
		const all = namesFor(Object.keys(BASELINE_TOOLSETS));
		expect(await toolNames(withSampling.client)).toEqual(all);
		expect(await toolNames(withoutSampling.client)).toEqual(all);
	});

	it("lists the two baseline prompts (plus session_timeout_one_day) and resources", async () => {
		const { client } = await startSession({ toolsets: "table" });
		const { prompts } = await client.listPrompts();
		// session_timeout_one_day was appended as one prompt. It has no resource, so the resource list below stays at the two baseline entries.
		expect(prompts.map(({ name, description }) => ({ name, description }))).toEqual([
			...BASELINE_PROMPTS.map(({ name, description }) => ({ name, description })),
			{
				name: "session_timeout_one_day",
				description: expect.stringContaining("session-lifetime timeout")
			}
		]);
		// Every prompt advertises its spec `arguments` over the wire, not the stripped `parameters`.
		expect(
			prompts.map(({ name, arguments: args }) => [
				name,
				args?.map((arg) => [arg.name, arg.required])
			])
		).toEqual([
			["arb_doc_generator", [["table_names", false]]],
			["story_generator", [["story_description", false]]],
			[
				"session_timeout_one_day",
				[
					["instance_url", false],
					["target_minutes", false],
					["apply", false]
				]
			]
		]);
		for (const prompt of prompts) {
			expect(prompt).not.toHaveProperty("parameters");
			for (const arg of prompt.arguments ?? []) expect(arg.description).toBeTruthy();
		}
		const { resources } = await client.listResources();
		expect(resources).toEqual(
			BASELINE_PROMPTS.map(({ uri, resourceName, description }) => ({
				uri,
				name: resourceName,
				description,
				mimeType: "text/plain"
			}))
		);
	});

	it.each(BASELINE_PROMPTS)(
		"retrieves actual $name prompt and resource bytes from the existing handlers",
		async (baseline) => {
			const { client } = await startSession({ toolsets: "table" });
			const prompt = await client.getPrompt({ name: baseline.name });
			expect(prompt.description).toBe(baseline.description);
			expect(prompt.messages).toHaveLength(1);
			expect(prompt.messages[0].role).toBe("user");
			const promptContent = prompt.messages[0].content;
			expect(promptContent.type).toBe("text");
			if (promptContent.type !== "text") throw new Error("Expected baseline text prompt");
			expect(promptContent.text).toHaveLength(baseline.length);
			expect(promptContent.text).toContain(baseline.marker);
			expect(createHash("sha256").update(promptContent.text).digest("hex")).toBe(
				baseline.sha256
			);
			const resource = await client.readResource({ uri: baseline.uri });
			expect(resource.contents).toEqual([
				{ uri: baseline.uri, mimeType: "text/plain", text: promptContent.text }
			]);
		}
	);

	it("rejects missing prompt/resource lookups and keeps the stdio connection usable", async () => {
		const { client } = await startSession({ toolsets: "table" });
		await expect(client.getPrompt({ name: "missing_prompt" })).rejects.toThrow(
			'Prompt "missing_prompt" not found'
		);
		await expect(client.readResource({ uri: "prompt://missing/resource" })).rejects.toThrow(
			'Resource "prompt://missing/resource" not found'
		);
		expect(await toolNames(client)).toEqual(namesFor(["table"]));
	});

	it("refuses invalid session_timeout_one_day arguments before returning any prompt text", async () => {
		const { client } = await startSession({ toolsets: "table" });
		await expect(
			client.getPrompt({
				name: "session_timeout_one_day",
				arguments: { instance_url: "not a url" }
			})
		).rejects.toThrow("instance_url must be an http or https URL");
		await expect(
			client.getPrompt({ name: "session_timeout_one_day", arguments: { target_minutes: "0" } })
		).rejects.toThrow("target_minutes must be a positive whole number");
		await expect(
			client.getPrompt({ name: "session_timeout_one_day", arguments: { apply: "maybe" } })
		).rejects.toThrow('apply must be "true" or "false"');
	});

	it("returns session_timeout_one_day text for a dev instance and for no arguments", async () => {
		const { client } = await startSession({ toolsets: "table" });
		const dev = await client.getPrompt({
			name: "session_timeout_one_day",
			arguments: { instance_url: "https://dev12345.service-now.com", apply: "false" }
		});
		expect(JSON.stringify(dev.messages)).toContain("sys_properties");
		const bare = await client.getPrompt({ name: "session_timeout_one_day" });
		expect(JSON.stringify(bare.messages)).toContain("sys_properties");
	});

	it("renders the resolved session_timeout_one_day arguments into the returned text", async () => {
		const { client } = await startSession({ toolsets: "table" });
		const textOfPrompt = async (args?: Record<string, string>) => {
			const prompt = await client.getPrompt({ name: "session_timeout_one_day", arguments: args });
			const content = prompt.messages[0].content;
			if (content.type !== "text") throw new Error("Expected text prompt");
			return content.text;
		};
		const applied = await textOfPrompt({
			instance_url: "https://dev12345.service-now.com",
			apply: "true"
		});
		expect(applied).toContain("## Resolved arguments (from prompts/get)");
		expect(applied).toContain("- `instance_url`: `https://dev12345.service-now.com`");
		expect(applied).toContain("- `apply`: `true`");
		expect(applied).toContain("- `target_minutes`: `1440`");
		const bare = await textOfPrompt();
		expect(bare).toContain("- `apply`: `false`");
		expect(bare).toContain("configured through `SNC_BASE_URL` will be used");
		expect(bare).not.toBe(applied);
	});

	it("starts the real entrypoint with default stdio, and protocol-clean stdout", async () => {
		const api = await startFakeApi();
		const session = await startSession({
			entrypoint: true,
			toolsets: "table",
			apiUrl: api.url
		});
		expect(await toolNames(session.client)).toEqual(namesFor(["table"]));
		const prompt = await session.client.getPrompt({ name: "story_generator" });
		expect(prompt.messages[0].content.type).toBe("text");
		await session.client.readResource({ uri: BASELINE_PROMPTS[0].uri });
		const result = await session.client.callTool({ name: "not_a_real_tool", arguments: {} });
		expect(result.isError).toBe(true);
		expect(session.errors, session.stderr()).toEqual([]);
		expect(session.stderr()).toContain("Server connected to transport");
		expect(session.stderr()).toContain("Toolsets enabled: table");
		await closeSession(session);
		expect(api.requests).toEqual([]);
	});

	it("creates a Script Include with the legacy non-eliciting default template using only loopback HTTP", async () => {
		const api = await startFakeApi();
		const { client } = await startSession({ toolsets: "script_include", apiUrl: api.url });
		const result = await client.callTool({
			name: "create_script_include",
			arguments: { name: "FixtureClass" }
		});
		expect(result.isError).not.toBe(true);
		expect(JSON.parse(textOf(result))).toMatchObject({
			success: true,
			script_include: { name: "FixtureClass" }
		});
		expect(api.requests.map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
			"GET /api/now/table/sys_scope",
			"POST /api/now/table/sys_script_include"
		]);
		expect(api.requests[0].url.searchParams.get("sysparm_query")).toBe("scope=global");
		expect(api.requests[1].url.searchParams.get("sysparm_transaction_scope")).toBe(
			"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		);
		expect(api.requests[1].data).toMatchObject({
			name: "FixtureClass",
			active: true,
			client_callable: false
		});
		expect(api.requests[1].data?.script).toContain("FixtureClass.prototype");
		expect(api.requests[1].authorization).toBe(
			`Basic ${Buffer.from("stdio-fixture:local-only").toString("base64")}`
		);
	});

	it.each(["accept", "decline", "cancel"] as const)(
		"handles real create_script_include elicitation action %s",
		async (action) => {
			const api = await startFakeApi();
			const elicited: Array<{ method: string; params: unknown }> = [];
			const { client } = await startSession({
				toolsets: "script_include",
				apiUrl: api.url,
				capabilities: { elicitation: { form: {} } },
				configure: (client) =>
					client.setRequestHandler("elicitation/create", async (request) => {
						elicited.push({ method: request.method, params: request.params });
						if (action !== "accept") return { action };
						const content: Record<string, string> =
							elicited.length === 1
								? { scope: "x_fixture" }
								: { template: "constants" };
						return { action: "accept", content };
					})
			});
			const result = await client.callTool({
				name: "create_script_include",
				arguments: { name: "FixtureClass" }
			});
			expect(result.isError, textOf(result)).not.toBe(true);
			expect(JSON.parse(textOf(result))).toMatchObject({
				success: true,
				script_include: { name: "FixtureClass" }
			});
			expect(elicited).toHaveLength(2);
			expect(elicited[0].params).toMatchObject({
				message: "[Optional] Enter the scope name, id or sys_id",
				requestedSchema: { type: "object", properties: { scope: { type: "string" } } }
			});
			expect(elicited[1].params).toMatchObject({
				message: "Select the template for the script include",
				requestedSchema: { type: "object", required: ["template"] }
			});
			expect(api.requests.map(({ method, url }) => `${method} ${url.pathname}`)).toEqual([
				"GET /api/now/table/sys_scope",
				"POST /api/now/table/sys_script_include"
			]);
			expect(api.requests[0].url.searchParams.get("sysparm_query")).toBe(
				action === "accept" ? "scope=x_fixture" : "scope=global"
			);
			expect(api.requests[1].url.searchParams.get("sysparm_transaction_scope")).toBe(
				action === "accept"
					? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
					: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
			);
			const script = api.requests[1].data?.script;
			expect(script).toEqual(expect.any(String));
			expect(script).toContain("FixtureClass");
			expect(script).toContain("FixtureClass.prototype");
			if (action === "accept") expect(script).toContain("return this.CONSTANTS[key]");
			else expect(script).not.toContain("CONSTANTS");
		},
		15000
	);
});
