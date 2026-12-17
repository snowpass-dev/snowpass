#!/usr/bin/env node
/**
 * ServiceNow MCP Server - main entry point.
 *
 * With no subcommand this runs the MCP server (stdio by default). See
 * src/cli/main.ts for `companion ...`, `doctor`, `--version` and `--help`.
 */
import { runCli } from "./cli/main.js";
import { sanitizeServerEnv } from "./config/env.js";

// Unset optional plugin values arrive as "" or a literal "${user_config.x}":
// treat them as absent everywhere (MCP server, companion, CLI, spawned children).
sanitizeServerEnv(process.env);

runCli(process.argv.slice(2)).then(
	(code) => {
		// Exit once stdout has drained (piped output would otherwise be cut).
		if (code !== null) process.stdout.write("", () => process.exit(code));
	},
	(error) => {
		console.error("servicenow-mcp failed:", error instanceof Error ? error.message : error);
		process.exit(1);
	}
);
