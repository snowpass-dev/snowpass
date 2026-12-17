/**
 * Toolset registry unit tests
 *
 * All tool category modules are mocked so the registry logic can be tested
 * without loading real tool/service chains.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

const { fakeToolset } = vi.hoisted(() => {
	const tool = (name: string, flags: Record<string, unknown> = {}) => ({
		definition: { name, inputSchema: { type: "object" as const } },
		handle: async () => ({ content: [] }),
		requiresSampling: false,
		...flags
	});
	const mutatingTool = (spec: string | ({ name: string } & Record<string, unknown>)) => {
		if (typeof spec === "string") return tool(spec, { mutates: true });
		const { name, ...rest } = spec;
		return tool(name, { mutates: true, ...rest });
	};
	return {
		fakeToolset: (
			id: string,
			names: string[],
			samplingNames: string[] = [],
			mutatingSpecs: (string | ({ name: string } & Record<string, unknown>))[] = []
		) => ({
			id,
			description: `${id} tools`,
			defaultEnabled: true,
			tools: [
				...names.map((n) => tool(n)),
				...samplingNames.map((n) => tool(n, { requiresSampling: true })),
				...mutatingSpecs.map((spec) => mutatingTool(spec))
			]
		})
	};
});

vi.mock("../tools/table/index.js", () => ({
	tableToolset: fakeToolset("table", ["get_table_data"], [], ["create_table_record"])
}));
vi.mock("../tools/security/index.js", () => ({
	securityToolset: fakeToolset("security", ["get_table_acls"])
}));
vi.mock("../tools/attachment/index.js", () => ({
	attachmentToolset: fakeToolset("attachment", [], [], ["upload_attachment"])
}));
vi.mock("../tools/application/index.js", () => ({
	applicationToolset: fakeToolset("application", [], [], ["create_application"])
}));
vi.mock("../tools/script_include/index.js", () => ({
	scriptIncludeToolset: fakeToolset("script_include", [], [], ["create_script_include"])
}));
vi.mock("../tools/instance/index.js", () => ({
	instanceToolset: fakeToolset("instance", ["instance_auth_tool"])
}));
vi.mock("../tools/service_portal/index.js", () => ({
	servicePortalToolset: fakeToolset("service_portal", [], [], ["create_sp_widget"])
}));
vi.mock("../tools/scripting/index.js", () => ({
	scriptingToolset: fakeToolset("scripting", [], [], [
		{ name: "execute_background_script", requiresScripting: true }
	])
}));
vi.mock("../tools/debugging/index.js", () => ({
	debuggingToolset: fakeToolset("debugging", ["get_system_logs"])
}));
vi.mock("../tools/update_set/index.js", () => ({
	updateSetToolset: fakeToolset(
		"update_set",
		["get_current_update_set", "list_update_sets", "preview_update_set"],
		[],
		["create_update_set", "switch_update_set", "complete_update_set"]
	)
}));

import { logger } from "../utils/index.js";
import {
	TOOLSETS,
	parseToolsets,
	getEnabledToolsets,
	isToolsetEnabled,
	resetToolsetsCache,
	toolRegistry,
	createToolRegistry,
	toolAvailability,
	type ToolAvailabilityCheck
} from "./index.js";

const ALL_IDS = [
	"table",
	"security",
	"attachment",
	"application",
	"script_include",
	"instance",
	"service_portal",
	"scripting",
	"debugging",
	"update_set"
];

const DEV_IDS = ["table", "security", "attachment", "application", "script_include", "service_portal"];

const originalEnv = process.env.SNC_TOOLSETS;

function setEnv(value: string | undefined) {
	if (value === undefined) {
		delete process.env.SNC_TOOLSETS;
	} else {
		process.env.SNC_TOOLSETS = value;
	}
}

describe("TOOLSETS registry", () => {
	it("should register every expected toolset id", () => {
		expect(TOOLSETS.map((t) => t.id)).toEqual(ALL_IDS);
	});

	it("should have complete metadata for every entry", () => {
		for (const def of TOOLSETS) {
			expect(def.description.length).toBeGreaterThan(0);
			expect(typeof def.defaultEnabled).toBe("boolean");
		}
	});
});

describe("parseToolsets", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return all default-enabled ids for undefined input", () => {
		expect(parseToolsets(undefined)).toEqual(new Set(ALL_IDS));
	});

	it("should return defaults for blank input", () => {
		expect(parseToolsets("   ")).toEqual(new Set(ALL_IDS));
	});

	it('should expand "all" to every registered id', () => {
		expect(parseToolsets("all")).toEqual(new Set(ALL_IDS));
	});

	it('should expand "default" to default-enabled ids', () => {
		expect(parseToolsets("default")).toEqual(new Set(ALL_IDS));
	});

	it('should expand "dev" to the dev subset', () => {
		expect(parseToolsets("dev")).toEqual(new Set(DEV_IDS));
	});

	it("should accept individual ids, trimming whitespace and lowercasing", () => {
		expect(parseToolsets(" TABLE , Security ")).toEqual(new Set(["table", "security"]));
	});

	it("should skip empty tokens between commas", () => {
		expect(parseToolsets(",,table,,")).toEqual(new Set(["table"]));
	});

	it("should combine the dev alias with explicit ids", () => {
		const result = parseToolsets("dev,debugging");
		expect(result).toEqual(new Set([...DEV_IDS, "debugging"]));
	});

	it("should warn and skip unknown ids while keeping valid ones", () => {
		const result = parseToolsets("table,nope");

		expect(result).toEqual(new Set(["table"]));
		expect(logger.warn).toHaveBeenCalledWith(
			{ toolset: "nope" },
			"Unknown toolset ID in SNC_TOOLSETS, skipping"
		);
	});

	it("should fall back to defaults when nothing valid was specified", () => {
		const result = parseToolsets("bogus_one,bogus_two");

		expect(result).toEqual(new Set(ALL_IDS));
		expect(logger.warn).toHaveBeenCalledWith(
			"No valid toolsets found in SNC_TOOLSETS, falling back to defaults"
		);
	});

	it('should resolve deprecated "browser" alias to "instance" with a deprecation warning', () => {
		const result = parseToolsets("browser");

		expect(result).toEqual(new Set(["instance"]));
		expect(logger.warn).toHaveBeenCalledWith(
			{ toolset: "browser", resolvedTo: "instance" },
			'Toolset "browser" was renamed to "instance"; update SNC_TOOLSETS'
		);
	});

	it('should deduplicate when both "browser" and "instance" are given', () => {
		const result = parseToolsets("browser,instance");

		expect(result).toEqual(new Set(["instance"]));
	});
});

describe("enabled toolset helpers", () => {
	afterEach(() => {
		setEnv(originalEnv);
		resetToolsetsCache();
	});

	it("should cache getEnabledToolsets until reset", () => {
		setEnv("table");
		resetToolsetsCache();

		const first = getEnabledToolsets();
		setEnv("security");
		expect(getEnabledToolsets()).toBe(first);

		resetToolsetsCache();
		expect(getEnabledToolsets()).toEqual(new Set(["security"]));
	});

	it("isToolsetEnabled should reflect the parsed env value", () => {
		setEnv("table,scripting");
		resetToolsetsCache();

		expect(isToolsetEnabled("table")).toBe(true);
		expect(isToolsetEnabled("scripting")).toBe(true);
		expect(isToolsetEnabled("instance")).toBe(false);
	});

	it("resetToolsetsCache should pick up env changes", () => {
		setEnv("table");
		resetToolsetsCache();
		expect(getEnabledToolsets()).toEqual(new Set(["table"]));

		setEnv("security");
		resetToolsetsCache();
		expect(getEnabledToolsets()).toEqual(new Set(["security"]));
	});
});

describe("toolRegistry", () => {
	const SAMPLING = { sampling: {} };

	afterEach(() => {
		setEnv(originalEnv);
		resetToolsetsCache();
	});

	it("listTools returns only enabled toolsets' tools, in toolset order", () => {
		setEnv("table,security");
		resetToolsetsCache();

		const names = toolRegistry.listTools(SAMPLING).map((t) => t.name);
		expect(names).toEqual(["get_table_data", "create_table_record", "get_table_acls"]);
	});

	it("listTools returns every tool when all toolsets are enabled and the client samples", () => {
		setEnv("all");
		resetToolsetsCache();

		expect(toolRegistry.listTools(SAMPLING)).toHaveLength(16);
	});

	it("findTool resolves a tool in an enabled toolset", () => {
		setEnv("table");
		resetToolsetsCache();

		const lookup = toolRegistry.findTool("get_table_data", {});
		expect(lookup.status).toBe("enabled");
		expect(lookup.status === "enabled" && lookup.tool.definition.name).toBe("get_table_data");
	});

	it("findTool reports the toolset of a disabled tool", () => {
		setEnv("table");
		resetToolsetsCache();

		expect(toolRegistry.findTool("instance_auth_tool", {})).toEqual({
			status: "disabled",
			toolsetId: "instance"
		});
	});

	it("findTool reports a name that matches no tool as unknown", () => {
		setEnv("all");
		resetToolsetsCache();

		expect(toolRegistry.findTool("no_such_tool", SAMPLING)).toEqual({ status: "unknown" });
	});

	it("findTool follows a reset of the enabled-toolset cache", () => {
		setEnv("table");
		resetToolsetsCache();
		expect(toolRegistry.findTool("get_table_acls", {}).status).toBe("disabled");

		setEnv("security");
		resetToolsetsCache();
		expect(toolRegistry.findTool("get_table_acls", {}).status).toBe("enabled");
	});
});

describe("sampling-dependent tools", () => {
	const SAMPLING = { sampling: {} };
	const toolsets = [
		fakeToolset("on", ["plain_tool"], ["sampling_tool"]),
		{ ...fakeToolset("off", [], ["other_sampling_tool"]), defaultEnabled: false }
	];
	const registry = createToolRegistry(toolsets, (id) => id === "on");

	it("listTools hides them from a client that cannot sample", () => {
		expect(registry.listTools(SAMPLING).map((t) => t.name)).toEqual(["plain_tool", "sampling_tool"]);
		expect(registry.listTools({}).map((t) => t.name)).toEqual(["plain_tool"]);
		expect(registry.listTools(undefined).map((t) => t.name)).toEqual(["plain_tool"]);
	});

	it("findTool treats one as unknown to a client that cannot sample", () => {
		// Unknown even though its toolset is disabled: enabling it would not help.
		expect(registry.findTool("other_sampling_tool", {})).toEqual({ status: "unknown" });
		expect(registry.findTool("other_sampling_tool", SAMPLING)).toEqual({
			status: "disabled",
			toolsetId: "off"
		});
	});
});

describe("registry availability", () => {
	const toolsets = [fakeToolset("on", ["read_tool"], [], ["write_tool"])];
	const blocked: ToolAvailabilityCheck = (tool) =>
		tool.mutates
			? { available: false, message: `"${tool.definition.name}" is unavailable` }
			: { available: true };

	it("hides an unavailable tool from listTools", () => {
		const registry = createToolRegistry(toolsets, () => true, blocked);

		expect(registry.listTools({}).map((tool) => tool.name)).toEqual(["read_tool"]);
	});

	it("resolves an unavailable tool as blocked with its message", () => {
		const registry = createToolRegistry(toolsets, () => true, blocked);

		expect(registry.findTool("write_tool", {})).toEqual({
			status: "blocked",
			message: '"write_tool" is unavailable'
		});
	});

	it("leaves read-only tools enabled", () => {
		const registry = createToolRegistry(toolsets, () => true, blocked);

		const lookup = registry.findTool("read_tool", {});
		expect(lookup.status).toBe("enabled");
	});

	it("reports a disabled toolset ahead of availability", () => {
		const registry = createToolRegistry(toolsets, () => false, blocked);

		expect(registry.findTool("write_tool", {})).toEqual({ status: "disabled", toolsetId: "on" });
	});

	it("treats availability as optional", () => {
		const registry = createToolRegistry(toolsets, () => true);

		expect(registry.listTools({}).map((tool) => tool.name)).toEqual(["read_tool", "write_tool"]);
		expect(registry.findTool("write_tool", {}).status).toBe("enabled");
	});
});

describe("production availability", () => {
	const SAMPLING = { sampling: {} };
	const originalWrite = process.env.SNC_WRITE_ENABLED;
	const originalScripting = process.env.SNC_SCRIPTING_ENABLED;
	const originalToolsets = process.env.SNC_TOOLSETS;

	beforeEach(() => {
		delete process.env.SNC_WRITE_ENABLED;
		delete process.env.SNC_SCRIPTING_ENABLED;
	});

	afterEach(() => {
		const restore = (key: string, value: string | undefined) => {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		};
		restore("SNC_WRITE_ENABLED", originalWrite);
		restore("SNC_SCRIPTING_ENABLED", originalScripting);
		setEnv(originalToolsets);
		resetToolsetsCache();
	});

	it("hides mutating tools while writes are disabled and names the setting", () => {
		process.env.SNC_WRITE_ENABLED = "false";
		setEnv("table");
		resetToolsetsCache();

		expect(toolRegistry.listTools(SAMPLING).map((tool) => tool.name)).toEqual([
			"get_table_data"
		]);
		expect(toolRegistry.findTool("create_table_record", {})).toEqual({
			status: "blocked",
			message:
				'"create_table_record" is unavailable: writes are disabled (SNC_WRITE_ENABLED=false).'
		});
	});

	it("keeps read-only tools available while writes are disabled", () => {
		process.env.SNC_WRITE_ENABLED = "false";

		expect(toolRegistry.findTool("get_table_acls", {}).status).toBe("enabled");
	});

	it("hides scripting tools while scripting is disabled", () => {
		process.env.SNC_SCRIPTING_ENABLED = "false";
		setEnv("scripting");
		resetToolsetsCache();

		expect(toolRegistry.findTool("execute_background_script", {})).toEqual({
			status: "blocked",
			message:
				'"execute_background_script" is unavailable: scripting is disabled (SNC_SCRIPTING_ENABLED=false).'
		});
	});

	it("exposes the production check for the dispatcher", () => {
		process.env.SNC_WRITE_ENABLED = "false";

		expect(toolAvailability({ definition: { name: "create_table_record" }, mutates: true } as any)).toEqual(
			{
				available: false,
				message:
					'"create_table_record" is unavailable: writes are disabled (SNC_WRITE_ENABLED=false).'
			}
		);
	});
});
