/**
 * CLI dispatch. Each mode loads only what it needs, so `--help`, `--version`
 * and `companion ...` never load the MCP server, and MCP stdio mode never
 * writes to stdout outside the protocol.
 */
import { CliUsageError, mcpEnvOverrides, parseCli, type McpInvocation } from "./args.js";
import { COMPANION_HELP, MAIN_HELP } from "./help.js";
import { processIO, type CliIO } from "./io.js";

/** Resolves with an exit code, or null when the MCP server keeps running. */
export async function runCli(argv: string[], io: CliIO = processIO): Promise<number | null> {
	let invocation;
	try {
		invocation = parseCli(argv);
	} catch (error) {
		if (error instanceof CliUsageError) {
			io.err(`servicenow-mcp: ${error.message}`);
			return 2;
		}
		throw error;
	}

	switch (invocation.kind) {
		case "help":
			io.out((invocation.topic === "companion" ? COMPANION_HELP : MAIN_HELP).trimEnd());
			return 0;
		case "version":
			io.out((await import("../version.js")).SERVER_VERSION);
			return 0;
		case "doctor": {
			const { runDoctor } = await import("./doctor.js");
			return runDoctor(io, invocation.json);
		}
		case "companion": {
			const { runCompanionCommand } = await import("./companion.js");
			try {
				return await runCompanionCommand(invocation, io);
			} catch (error) {
				io.err(
					`servicenow-mcp companion ${invocation.command}: ${(error as Error).message}`
				);
				return 1;
			}
		}
		case "mcp":
			await startMcp(invocation);
			return null;
	}
}

async function startMcp(invocation: McpInvocation): Promise<void> {
	Object.assign(process.env, mcpEnvOverrides(invocation));
	const { validateConfig } = await import("../config/index.js");
	const { logger } = await import("../utils/index.js");
	const { startServer, registerShutdownHandlers } = await import("../server/index.js");
	try {
		console.error("Starting ServiceNow MCP server...");
		validateConfig();
		registerShutdownHandlers();
		await startServer();
		console.error("ServiceNow MCP server initialized");
		logger.info("ServiceNow MCP server initialized");
	} catch (error) {
		console.error("CRITICAL ERROR DURING STARTUP:");
		console.error(error);
		logger.error("Server failed to start", {
			error:
				error instanceof Error
					? { message: error.message, stack: error.stack }
					: String(error)
		});
		process.exit(1);
	}

	// Make sure the companion is up (and current) so browser captures work while
	// this MCP runs. Best effort; tool calls retry on demand. Off with
	// SNC_COMPANION_AUTOSTART=false.
	const { ensureCompanionRunning } = await import("../auth/companionTransport.js");
	ensureCompanionRunning()
		.then((result) => {
			if (result.state === "failed" || result.state === "unreachable") {
				logger.warn("Companion is not available", { reason: result.reason });
			}
		})
		.catch((error) =>
			logger.warn("Companion start check failed", { error: (error as Error).message })
		);
}
