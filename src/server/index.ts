/**
 * MCP Server setup and initialization.
 *
 * Both transports (stdio and Streamable HTTP) build their server through
 * `createServer()`, so one implementation-info block, capability set and
 * handler wiring is shared. In v2 of the MCP SDK the v1
 * `discovery` / `execution` / `get` capability flags are gone — listing and
 * execution are implicit once the capability key is present.
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Server } from "@modelcontextprotocol/server";
import { logger, getErrorMessage } from "../utils/index.js";
import { getEnabledToolsets, TOOLSETS } from "../toolsets/index.js";
import { setupRequestHandlers } from "./toolHandler.js";
import { setupPromptHandlers } from "./promptHandler.js";
import { setupResourceHandlers } from "./resourceHandler.js";
import { SERVER_VERSION } from "../version.js";

export { SERVER_VERSION };

const IMPLEMENTATION_INFO = {
	name: "servicenow-mcp",
	version: SERVER_VERSION,
	description: "MCP server for ServiceNow integration",
	websiteUrl: "https://github.com/yadav-prakhar/servicenow-mcp"
};

const SERVER_CAPABILITIES = {
	tools: { listChanged: true },
	resources: { listChanged: true },
	prompts: { listChanged: true }
};

/**
 * The server instance that owns the current connection, closed on shutdown.
 *
 * Under stdio there is exactly one connection, so this is the server that owns
 * the process. Under Streamable HTTP each session gets its own `Server`;
 * `setActiveServer` repoints this reference at the newest one. Tool handlers do
 * not use it: they get their own session's server through `ToolContext`.
 */
let activeServer: Server;
let closeTransport: (() => Promise<void>) | undefined;
let shutdownPromise: Promise<void> | undefined;
let shutdownHandlersRegistered = false;

/**
 * Build a fully wired MCP server instance.
 *
 * Every call returns an independent server with its own handler registrations,
 * which is what Streamable HTTP requires (one server per session).
 */
export function createServer(): Server {
	const instance = new Server(IMPLEMENTATION_INFO, { capabilities: SERVER_CAPABILITIES });

	setupRequestHandlers(instance);
	setupPromptHandlers(instance);
	setupResourceHandlers(instance);

	return instance;
}

/** Point `activeServer` at a specific server instance. */
export function setActiveServer(instance: Server): void {
	activeServer = instance;
}

export function stopServer(): Promise<void> {
	if (shutdownPromise) return shutdownPromise;
	shutdownPromise = (async () => {
		if (closeTransport) await closeTransport();
		else await activeServer?.close();
	})();
	return shutdownPromise;
}

function handleShutdown(): void {
	logger.info("Shutting down server...");
	void stopServer().then(
		() => process.exit(0),
		(error) => {
			logger.error({ error: getErrorMessage(error) }, "Server shutdown failed");
			process.exit(1);
		}
	);
}

/**
 * Register graceful shutdown handlers
 */
export function registerShutdownHandlers(): void {
	if (shutdownHandlersRegistered) return;
	shutdownHandlersRegistered = true;
	// Handle SIGINT (Ctrl+C)
	process.on("SIGINT", handleShutdown);

	// Handle SIGTERM (system termination)
	process.on("SIGTERM", handleShutdown);
}

/** Report the enabled/disabled toolset split to stderr (stdio startup diagnostics). */
function reportEnabledToolsets(): void {
	const enabled = getEnabledToolsets();
	const disabled = TOOLSETS.filter((t) => !enabled.has(t.id)).map((t) => t.id);
	console.error(`Toolsets enabled: ${[...enabled].join(", ")}`);
	if (disabled.length > 0) {
		console.error(`Toolsets disabled: ${disabled.join(", ")}`);
	}
}

/**
 * Start the MCP server.
 *
 * Transport is selected by SNC_MCP_TRANSPORT: "stdio" (the default) or "http".
 * stdio stays the default so existing local-client configurations keep working
 * untouched; Streamable HTTP is opt-in.
 */
export async function startServer(): Promise<void> {
	try {
		const transportKind = (process.env.SNC_MCP_TRANSPORT || "stdio").trim().toLowerCase();
		if (transportKind !== "stdio" && transportKind !== "http") {
			throw new Error(`Unsupported MCP transport: ${transportKind}`);
		}
		shutdownPromise = undefined;
		reportEnabledToolsets();

		if (transportKind === "http") {
			// Imported lazily so stdio-only deployments never load the HTTP stack.
			const { startHttpServer } = await import("./http/index.js");
			const runtime = await startHttpServer(createServer, setActiveServer);
			closeTransport = runtime.close;
		} else {
			await startStdioServer();
		}
	} catch (error) {
		console.error("ERROR in startServer:");
		console.error("Error type:", typeof error);
		if (error instanceof Error) {
			console.error("Error message:", error.message);
			console.error("Error stack:", error.stack);
			if ("code" in error) {
				console.error("Error code:", (error as any).code);
			}
		} else {
			console.error("Error value:", error);
		}

		logger.error("Failed to start server", {
			error: error instanceof Error ? { ...error, stack: error.stack } : String(error)
		});

		// Give some time for logs to flush
		await new Promise((resolve) => setTimeout(resolve, 100));
		process.exit(1);
	}
}

/** stdio transport: one server instance owns the process. */
async function startStdioServer(): Promise<void> {
	console.error("Setting up request/tool handlers...");
	const instance = createServer();
	setActiveServer(instance);

	console.error("Creating stdio transport...");
	const transport = new StdioServerTransport();

	console.error("Connecting to transport...");
	await instance.connect(transport);

	console.error("Server connected to transport");
	logger.info("ServiceNow MCP server started with stdio transport");
}
