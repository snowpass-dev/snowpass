import { describe, expect, it } from "vitest";
import { CliUsageError, mcpEnvOverrides, parseCli } from "./args.js";
import { runCli } from "./main.js";

const companion = (args: string[]) => {
	const parsed = parseCli(["companion", ...args]);
	if (parsed.kind !== "companion") throw new Error(`expected companion, got ${parsed.kind}`);
	return parsed;
};

describe("parseCli", () => {
	it("runs the MCP server by default and maps flags to SNC_MCP_* overrides", () => {
		expect(parseCli([])).toEqual({ kind: "mcp", transport: undefined, host: undefined, port: undefined, path: undefined });
		const parsed = parseCli(["--transport", "HTTP", "--host", "0.0.0.0", "--port", "3100", "--path", "/x"]);
		expect(parsed).toEqual({ kind: "mcp", transport: "http", host: "0.0.0.0", port: 3100, path: "/x" });
		expect(mcpEnvOverrides(parsed as never)).toEqual({
			SNC_MCP_TRANSPORT: "http",
			SNC_MCP_HTTP_HOST: "0.0.0.0",
			SNC_MCP_HTTP_PORT: "3100",
			SNC_MCP_HTTP_PATH: "/x"
		});
		expect(mcpEnvOverrides({ kind: "mcp" })).toEqual({});
	});

	it("parses --version, --help, doctor and help topics", () => {
		expect(parseCli(["--version"])).toEqual({ kind: "version" });
		expect(parseCli(["-v"])).toEqual({ kind: "version" });
		expect(parseCli(["--help"])).toEqual({ kind: "help", topic: "main" });
		expect(parseCli(["help", "companion"])).toEqual({ kind: "help", topic: "companion" });
		expect(parseCli(["companion"])).toEqual({ kind: "help", topic: "companion" });
		expect(parseCli(["companion", "start", "--help"])).toEqual({ kind: "help", topic: "companion" });
		expect(parseCli(["doctor", "--json"])).toEqual({ kind: "doctor", json: true });
	});

	it("parses companion commands and their flags", () => {
		expect(companion(["start", "--foreground", "--port", "47611", "--allow-host", "a.local", "--allow-host", "b.local", "--managed-by", "spawn"])).toMatchObject({
			command: "start",
			foreground: true,
			port: 47611,
			allowHosts: ["a.local", "b.local"],
			managedBy: "spawn"
		});
		expect(companion(["status", "--json"])).toMatchObject({ command: "status", json: true });
		expect(companion(["pair", "--label", "Work Chrome"])).toMatchObject({ command: "pair", label: "Work Chrome" });
		expect(companion(["unpair", "--id", "p1"])).toMatchObject({ command: "unpair", id: "p1", all: false });
		expect(companion(["unpair", "--all"])).toMatchObject({ command: "unpair", all: true });
		expect(companion(["forget", "https://acme.service-now.com"])).toMatchObject({ command: "forget", url: "https://acme.service-now.com" });
		expect(companion(["reset", "--yes"])).toMatchObject({ command: "reset", yes: true });
		expect(companion(["rotate-key", "--to", "keychain"])).toMatchObject({ command: "rotate-key", keyTarget: "keychain" });
		expect(companion(["rotate-key", "--to", "file"])).toMatchObject({ keyTarget: "file" });
		expect(companion(["rotate-key"])).not.toHaveProperty("keyTarget");
		for (const command of ["stop", "restart", "install", "uninstall", "list", "rotate-key"]) {
			expect(companion([command]).command).toBe(command);
		}
	});

	it("rejects bad usage with CliUsageError", () => {
		const bad: string[][] = [
			["serve"],
			["--transport", "sse"],
			["--port", "0"],
			["--port", "70000"],
			["--port", "abc"],
			["--path", "mcp"],
			["--nope"],
			["companion", "explode"],
			["companion", "stop", "--json"],
			["companion", "status", "extra"],
			["companion", "unpair"],
			["companion", "unpair", "--id", "x", "--all"],
			["companion", "forget"],
			["companion", "forget", "a", "b"],
			["companion", "reset"],
			["companion", "rotate-key", "--to", "env-key"],
			["companion", "list", "--to", "file"],
			["companion", "start", "--managed-by", "cron"],
			["companion", "pair", "--label", ""],
			["companion", "start", "--port"],
			["doctor", "extra"]
		];
		for (const args of bad) expect(() => parseCli(args), args.join(" ")).toThrow(CliUsageError);
	});
});

describe("runCli", () => {
	const capture = () => {
		const out: string[] = [];
		const err: string[] = [];
		return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
	};

	it("prints help and version on stdout and usage errors on stderr with exit 2", async () => {
		const help = capture();
		expect(await runCli(["--help"], help.io)).toBe(0);
		expect(help.out.join("\n")).toContain("servicenow-mcp companion <command>");

		const version = capture();
		expect(await runCli(["--version"], version.io)).toBe(0);
		expect(version.out).toEqual([expect.stringMatching(/^\d+\.\d+\.\d+/)]);

		const usage = capture();
		expect(await runCli(["companion", "reset"], usage.io)).toBe(2);
		expect(usage.out).toEqual([]);
		expect(usage.err[0]).toContain("--yes");
	});
});
