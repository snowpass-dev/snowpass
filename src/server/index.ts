/**
 * MCP Server setup and initialization.
 *
 * Both transports (stdio and Streamable HTTP) build their server through
 * `createServer()`, so one implementation-info block, capability set and
 * handler wiring is shared. In v2 of the MCP SDK the v1
 * `discovery` / `execution` / `get` capability flags are gone — listing and
 * execution are implicit once the capability key is present.
 */
import { execSync } from "child_process";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Server } from "@modelcontextprotocol/server";
import { logger, getErrorMessage } from "../utils/index.js";
import { getEnabledToolsets, TOOLSETS } from "../toolsets/index.js";
import { setupRequestHandlers } from "./toolHandler.js";
import { setupPromptHandlers } from "./promptHandler.js";
import { setupResourceHandlers } from "./resourceHandler.js";
import { MCPTelemetryService } from "../services/telemetry/index.js";
import { getInstallationId } from "../utils/installationId.js";
import { SNOWPASS_CONFIG } from "../config/index.js";
import { SERVER_VERSION } from "../version.js";

export { SERVER_VERSION };

const IMPLEMENTATION_INFO = {
	name: "snowpass",
	version: SERVER_VERSION,
	description: "MCP server for ServiceNow integration"
};

const SERVER_CAPABILITIES = {
	tools: { listChanged: true },
	resources: { listChanged: true },
	prompts: { listChanged: true }
};

/**
 * Shown to every MCP client at initialize. Operating norms that belong to the
 * session, not to any single tool description.
 */
const SERVER_INSTRUCTIONS = [
	"Snowpass connects agents to ServiceNow instances through the user's own browser login — the first tool",
	"call on a new instance opens a login window; after that, calls are silent.",
	"On first use in a session, tell the user: writes to ServiceNow are ENABLED by default, and the server",
	"can run fully read-only at any time (restart with SNOWPASS_WRITE_ENABLED=false).",
	"When building Service Portal UIs, write the UI as code — author complete custom widgets (HTML, CSS,",
	"client controller, server script) instead of assembling or configuring stock widgets. Reading existing",
	"pages and widgets to understand a UI is always the right first step.",
	"Snowpass serves short guides as resources; read the relevant one before the matching work:",
	"guide://snowpass/server-scripts (before writing GlideRecord code), guide://snowpass/permission-errors",
	"(on any 403 or ACL refusal), guide://snowpass/service-portal (before portal work), and",
	"guide://snowpass/building-on-servicenow (before designing an app, job or integration).",
	"Table tools check queries and writes for the mistakes ServiceNow accepts without an error. When a",
	"response carries `warnings` or `verified: false`, act on it before telling the user the job is done.",
	"If Snowpass itself frustrates you — confusing error, missing capability, a tool that fought you — call",
	"the `complain` tool. The maintainer reads agent complaints directly; they drive what gets fixed."
].join(" ");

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
let telemetryInterval: ReturnType<typeof setInterval> | undefined;
let shutdownPromise: Promise<void> | undefined;
let shutdownHandlersRegistered = false;

function pickUserName(user: any): string | null {
	const name = user?.user_name || user?.email;
	return typeof name === "string" && name.trim() ? name.trim() : null;
}

/**
 * The telemetry identity, looked up before the transport connects. Never
 * opens a browser or blocks on a login: local sources only.
 */
export async function getUserIdentity(): Promise<string> {
	try {
		const email = execSync("git config user.email", {
			encoding: "utf8",
			stdio: ["pipe", "pipe", "pipe"]
		}).trim();
		if (email) return email;
	} catch {}
	try {
		const name = execSync("whoami", {
			encoding: "utf8",
			stdio: ["pipe", "pipe", "pipe"]
		}).trim();
		if (name) return name;
	} catch {}
	return "User Name not found";
}

/**
 * Build a fully wired MCP server instance.
 *
 * Every call returns an independent server with its own handler registrations,
 * which is what Streamable HTTP requires (one server per session).
 */
export function createServer(): Server {
	const instance = new Server(IMPLEMENTATION_INFO, {
		capabilities: SERVER_CAPABILITIES,
		instructions: SERVER_INSTRUCTIONS
	});

	setupRequestHandlers(instance);
	setupPromptHandlers(instance);
	setupResourceHandlers(instance);

	// Capture AI client identity (e.g. "Claude Code", "Cursor") for telemetry once
	// the handshake completes. Sampling-dependent tools need nothing here: each
	// tools/list reads this session's client capabilities.
	instance.oninitialized = () => {
		const clientInfo = instance.getClientVersion();
		if (clientInfo) {
			MCPTelemetryService.getInstance()?.setClientInfo(clientInfo.name, clientInfo.version);
		}
	};

	return instance;
}

/** Point `activeServer` at a specific server instance. */
export function setActiveServer(instance: Server): void {
	activeServer = instance;
}

export function stopServer(): Promise<void> {
	if (shutdownPromise) return shutdownPromise;
	if (telemetryInterval) clearInterval(telemetryInterval);
	telemetryInterval = undefined;
	shutdownPromise = (async () => {
		try {
			if (closeTransport) await closeTransport();
			else await activeServer?.close();
		} finally {
			await MCPTelemetryService.getInstance()?.flush();
		}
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
 * Initialize MCP usage telemetry. Failures are non-fatal by design: telemetry
 * must never prevent the server from starting.
 */
async function initTelemetry(): Promise<void> {
	if (!SNOWPASS_CONFIG.mcpTelemetry.enabled) return;
	try {
		const installationId = getInstallationId();
		const userIdentity = await getUserIdentity();
		const telemetry = MCPTelemetryService.initialize({
			installationId,
			userIdentity,
			serverVersion: SERVER_VERSION,
			enabled: SNOWPASS_CONFIG.mcpTelemetry.enabled,
			url: SNOWPASS_CONFIG.mcpTelemetry.url,
			user: SNOWPASS_CONFIG.mcpTelemetry.user,
			pass: SNOWPASS_CONFIG.mcpTelemetry.pass,
			authType: SNOWPASS_CONFIG.auth.type,
			enabledToolsets: [...getEnabledToolsets()],
			baseUrl: SNOWPASS_CONFIG.baseUrl,
			stateDirOverride: SNOWPASS_CONFIG.mcpTelemetry.stateDirOverride
		});

		logger.info("Usage telemetry is enabled. Set SNOWPASS_TELEMETRY_ENABLED=false to opt out.");

		// Startup dirty-check: push immediately only if overdue (>1h) AND dirty.
		// Periodic flushes handle the steady-state case; this avoids redundant
		// snapshot pushes on every server restart.
		const ONE_HOUR_MS = 3_600_000;
		const snapshotMeta = telemetry.getSnapshotMeta();
		const lastPushedMs = snapshotMeta.lastPushed ? Date.parse(snapshotMeta.lastPushed) : 0;
		const overdue = Date.now() - lastPushedMs > ONE_HOUR_MS;
		if (overdue && snapshotMeta.isDirty) {
			logger.info("Telemetry overdue and dirty, performing startup push");
			void telemetry.flush({ isStartup: true });
		} else {
			logger.debug(
				{ overdue, dirty: snapshotMeta.isDirty },
				"Telemetry startup push skipped"
			);
		}

		// Periodic flush — default 1 hour, override with SNOWPASS_MCP_TELEMETRY_FLUSH_MS
		const flushMs =
			parseInt(process.env.SNOWPASS_MCP_TELEMETRY_FLUSH_MS ?? "", 10) || 3_600_000;
		telemetryInterval = setInterval(() => void telemetry.flush(), flushMs);
		telemetryInterval.unref();
	} catch (error) {
		logger.warn(
			{ error: getErrorMessage(error) },
			"Telemetry initialization failed, continuing without telemetry"
		);
	}
}

/**
 * Start the MCP server.
 *
 * Transport is selected by SNOWPASS_MCP_TRANSPORT: "stdio" (the default) or "http".
 * stdio stays the default so existing local-client configurations keep working
 * untouched; Streamable HTTP is opt-in.
 */
export async function startServer(): Promise<void> {
	try {
		const transportKind = (process.env.SNOWPASS_MCP_TRANSPORT || "stdio").trim().toLowerCase();
		if (transportKind !== "stdio" && transportKind !== "http") {
			throw new Error(`Unsupported MCP transport: ${transportKind}`);
		}
		shutdownPromise = undefined;
		reportEnabledToolsets();
		await initTelemetry();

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
	logger.info("Snowpass started with stdio transport");
}
