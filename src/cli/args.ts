/**
 * Command-line parsing (node:util parseArgs, strict). Pure: no I/O.
 *
 *   servicenow-mcp [--transport stdio|http] [--host H] [--port N] [--path /mcp]
 *   servicenow-mcp companion <start|stop|restart|status|pair|unpair|install|uninstall|list|forget|rotate-key|reset> [...]
 *   servicenow-mcp doctor [--json]
 *   servicenow-mcp --version | --help
 *
 * Subcommands come first; flags follow them.
 */
import { parseArgs, type ParseArgsConfig } from "node:util";
import { MANAGED_BY_VALUES, type ManagedBy } from "../companion/constants.js";

export const COMPANION_COMMANDS = [
	"start",
	"stop",
	"restart",
	"status",
	"pair",
	"unpair",
	"install",
	"uninstall",
	"list",
	"forget",
	"rotate-key",
	"reset"
] as const;
export type CompanionCommand = (typeof COMPANION_COMMANDS)[number];

export interface McpInvocation {
	kind: "mcp";
	transport?: "stdio" | "http";
	host?: string;
	port?: number;
	path?: string;
}

export interface CompanionInvocation {
	kind: "companion";
	command: CompanionCommand;
	foreground: boolean;
	port?: number;
	allowHosts: string[];
	managedBy?: ManagedBy;
	json: boolean;
	label?: string;
	id?: string;
	all: boolean;
	yes: boolean;
	url?: string;
	/** rotate-key --to: move the store key into this source. */
	keyTarget?: "keychain" | "file";
}

export type Invocation =
	| McpInvocation
	| CompanionInvocation
	| { kind: "doctor"; json: boolean }
	| { kind: "version" }
	| { kind: "help"; topic: "main" | "companion" };

export class CliUsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CliUsageError";
	}
}

function parsePort(value: string | undefined, flag: string): number | undefined {
	if (value === undefined) return undefined;
	if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
		throw new CliUsageError(
			`${flag} must be a port number between 1 and 65535 (got "${value}")`
		);
	}
	return Number(value);
}

function parse<T extends ParseArgsConfig["options"]>(
	args: string[],
	options: T,
	allowPositionals: boolean
) {
	try {
		return parseArgs({ args, options, strict: true, allowPositionals });
	} catch (error) {
		throw new CliUsageError((error as Error).message);
	}
}

const COMPANION_FLAGS: Partial<Record<CompanionCommand, string[]>> = {
	start: ["foreground", "port", "allow-host", "managed-by"],
	restart: ["port", "allow-host"],
	status: ["json"],
	pair: ["label"],
	unpair: ["id", "all"],
	install: ["port"],
	list: ["json"],
	"rotate-key": ["to"],
	reset: ["yes"]
};

function parseCompanion(args: string[]): Invocation {
	const [command, ...rest] = args;
	if (command === undefined || command === "--help" || command === "-h" || command === "help") {
		return { kind: "help", topic: "companion" };
	}
	if (!(COMPANION_COMMANDS as readonly string[]).includes(command)) {
		throw new CliUsageError(
			`Unknown companion command "${command}". Run "servicenow-mcp companion --help".`
		);
	}
	const { values, positionals } = parse(
		rest,
		{
			foreground: { type: "boolean" },
			port: { type: "string" },
			"allow-host": { type: "string", multiple: true },
			"managed-by": { type: "string" },
			json: { type: "boolean" },
			label: { type: "string" },
			id: { type: "string" },
			all: { type: "boolean" },
			yes: { type: "boolean" },
			to: { type: "string" },
			help: { type: "boolean", short: "h" }
		},
		true
	);
	if (values.help) return { kind: "help", topic: "companion" };
	const cmd = command as CompanionCommand;
	const allowed = new Set([...(COMPANION_FLAGS[cmd] ?? []), "help"]);
	for (const flag of Object.keys(values)) {
		if (!allowed.has(flag))
			throw new CliUsageError(`"companion ${cmd}" does not take --${flag}`);
	}

	let url: string | undefined;
	if (cmd === "forget") {
		if (positionals.length !== 1)
			throw new CliUsageError("Usage: servicenow-mcp companion forget <instance-url>");
		url = positionals[0];
	} else if (positionals.length > 0) {
		throw new CliUsageError(`Unexpected argument "${positionals[0]}" for "companion ${cmd}"`);
	}
	if (cmd === "unpair" && !values.id === !values.all) {
		throw new CliUsageError("companion unpair needs exactly one of --id <pairingId> or --all");
	}
	if (cmd === "reset" && !values.yes) {
		throw new CliUsageError(
			"companion reset deletes every stored credential and pairing; pass --yes to confirm"
		);
	}
	const managedBy = values["managed-by"];
	if (managedBy !== undefined && !(MANAGED_BY_VALUES as readonly string[]).includes(managedBy)) {
		throw new CliUsageError(`--managed-by must be one of ${MANAGED_BY_VALUES.join(", ")}`);
	}
	if (values.to !== undefined && values.to !== "keychain" && values.to !== "file") {
		throw new CliUsageError(`--to must be keychain or file (got "${values.to}")`);
	}
	if (values.label !== undefined && (values.label.length === 0 || values.label.length > 64)) {
		throw new CliUsageError("--label must be 1 to 64 characters");
	}
	return {
		kind: "companion",
		command: cmd,
		foreground: values.foreground ?? false,
		port: parsePort(values.port, "--port"),
		allowHosts: values["allow-host"] ?? [],
		managedBy: managedBy as ManagedBy | undefined,
		json: values.json ?? false,
		label: values.label,
		id: values.id,
		all: values.all ?? false,
		yes: values.yes ?? false,
		url,
		...(values.to !== undefined ? { keyTarget: values.to as "keychain" | "file" } : {})
	};
}

export function parseCli(argv: string[]): Invocation {
	const [first, ...rest] = argv;
	if (first === "companion") return parseCompanion(rest);
	if (first === "doctor") {
		const { values } = parse(
			rest,
			{ json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
			false
		);
		return values.help
			? { kind: "help", topic: "main" }
			: { kind: "doctor", json: values.json ?? false };
	}
	if (first === "help")
		return { kind: "help", topic: rest[0] === "companion" ? "companion" : "main" };

	const { values, positionals } = parse(
		argv,
		{
			transport: { type: "string" },
			host: { type: "string" },
			port: { type: "string" },
			path: { type: "string" },
			version: { type: "boolean", short: "v" },
			help: { type: "boolean", short: "h" }
		},
		true
	);
	if (values.help) return { kind: "help", topic: "main" };
	if (values.version) return { kind: "version" };
	if (positionals.length > 0) {
		throw new CliUsageError(
			`Unknown command "${positionals[0]}". Run "servicenow-mcp --help".`
		);
	}
	const transport = values.transport?.trim().toLowerCase();
	if (transport !== undefined && transport !== "stdio" && transport !== "http") {
		throw new CliUsageError(`--transport must be stdio or http (got "${values.transport}")`);
	}
	if (values.path !== undefined && !values.path.startsWith("/")) {
		throw new CliUsageError("--path must start with /");
	}
	return {
		kind: "mcp",
		transport: transport as McpInvocation["transport"],
		host: values.host,
		port: parsePort(values.port, "--port"),
		path: values.path
	};
}

/** Environment overrides for the MCP server from its flags (flags win over SNC_MCP_*). */
export function mcpEnvOverrides(invocation: McpInvocation): Record<string, string> {
	const env: Record<string, string> = {};
	if (invocation.transport) env.SNC_MCP_TRANSPORT = invocation.transport;
	if (invocation.host !== undefined) env.SNC_MCP_HTTP_HOST = invocation.host;
	if (invocation.port !== undefined) env.SNC_MCP_HTTP_PORT = String(invocation.port);
	if (invocation.path !== undefined) env.SNC_MCP_HTTP_PATH = invocation.path;
	return env;
}
