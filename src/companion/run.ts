/**
 * `servicenow-mcp companion start --foreground`: run the companion in this
 * process until SIGINT/SIGTERM or POST /companion/shutdown.
 *
 * Exit codes:
 *   0  after a normal stop;
 *   75 when a service-managed companion was asked to restart for an upgrade
 *      (launchd/systemd/the Windows launcher then start it again);
 *   78 for a startup failure that retrying cannot fix (the key cannot be
 *      produced, an unsafe home), so a service manager stops restarting it —
 *      except under launchd, which cannot filter exit codes: there a
 *      service-managed companion exits 0 for these;
 *   1  for every other startup failure — including a port already held by a
 *      companion, so a service manager keeps retrying instead of trusting
 *      whatever answers on the port.
 * A startup failure of this home is also recorded in <home>/startup-error.json,
 * so the MCP that spawned this process (with stdio ignored) can tell the user
 * why. Losing the home lock to a running companion is not recorded.
 */
import { DEFAULT_COMPANION_PORT, SERVICE_NAME, type ManagedBy } from "./constants.js";
import { startCompanionServer, type CompanionHandle } from "./bootstrap.js";
import { EnvelopeError, KeyConfigError, KeyUnavailableError } from "./crypto.js";
import { UnsafeHomeError, ensureSafeHome } from "./fsutil.js";
import { HomeLockedError, writeStartupError } from "./lock.js";
import { createCompanionLogger } from "./log.js";
import { companionPaths, type CompanionPaths } from "./paths.js";
import { FATAL_CONFIG_EXIT_CODE, RESTART_EXIT_CODE } from "./service.js";

export interface RunCompanionOptions {
	port?: number;
	allowHosts?: string[];
	managedBy: ManagedBy;
	version: string;
	env?: NodeJS.ProcessEnv;
	/** Tee logs to stderr as well as the log file. */
	stderrLogs?: boolean;
	/** Install SIGINT/SIGTERM/SIGHUP handlers (default true). */
	handleSignals?: boolean;
	platform?: NodeJS.Platform;
}

/** A startup failure that retrying will not fix. */
function isConfigFatal(error: unknown): boolean {
	return (
		error instanceof KeyUnavailableError ||
		error instanceof KeyConfigError ||
		error instanceof UnsafeHomeError ||
		(error instanceof EnvelopeError && error.reason === "unsupported")
	);
}

function fatalExitCode(options: RunCompanionOptions): number {
	const platform = options.platform ?? process.platform;
	return options.managedBy === "service" && platform === "darwin" ? 0 : FATAL_CONFIG_EXIT_CODE;
}

async function healthyCompanionOn(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}/health`, {
			signal: AbortSignal.timeout(1500)
		});
		const body = (await response.json()) as { service?: string };
		return body?.service === SERVICE_NAME;
	} catch {
		return false;
	}
}

/** A startup failure as the user should read it, with what to do next. */
export function describeStartupError(
	error: unknown,
	paths: CompanionPaths
): { code: string; message: string } {
	if (
		error instanceof KeyUnavailableError ||
		(error instanceof EnvelopeError && error.reason === "unsupported")
	) {
		return {
			code:
				error instanceof KeyUnavailableError ? `key_${error.reason}` : "store_unsupported",
			message: `${error.message} To give up on the stored credentials and start empty instead, stop every companion and move ${paths.store} (and ${paths.keyFile}, if present) out of ${paths.home}.`
		};
	}
	if (error instanceof KeyConfigError) return { code: "key_config", message: error.message };
	if (error instanceof HomeLockedError) return { code: error.code, message: error.message };
	if (error instanceof UnsafeHomeError) return { code: "home_unsafe", message: error.message };
	return { code: "start_failed", message: (error as Error)?.message ?? String(error) };
}

/** Resolves with the process exit code once the companion stops. */
export async function runCompanionForeground(options: RunCompanionOptions): Promise<number> {
	const env = options.env ?? process.env;
	const paths = companionPaths(env);
	// Before anything (the logger included) creates files in the home.
	try {
		await ensureSafeHome(paths.home);
	} catch (error) {
		process.stderr.write(`Companion failed to start: ${(error as Error).message}\n`);
		return isConfigFatal(error) ? fatalExitCode(options) : 1;
	}
	const logger = createCompanionLogger({ logFile: paths.logFile, stderr: options.stderrLogs });
	const port = options.port ?? DEFAULT_COMPANION_PORT;

	let handle: CompanionHandle;
	try {
		handle = await startCompanionServer({
			port,
			paths,
			version: options.version,
			managedBy: options.managedBy,
			allowHosts: options.allowHosts,
			env,
			logger
		});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
			if (await healthyCompanionOn(port)) {
				// Not an error worth recording: the MCP finds that companion.
				logger.info({ port }, "A companion is already running on this port; exiting");
				process.stderr.write(`A companion is already running on 127.0.0.1:${port}.\n`);
				return 1;
			}
			const message = `Port ${port} on 127.0.0.1 is in use by another program. Start the companion with --port <n> (or set SNC_COMPANION_PORT) and pair the extension again.`;
			logger.error({ port }, "Port is in use by another program");
			await writeStartupError(paths.startupError, { code: "port_in_use", message });
			process.stderr.write(`${message}\n`);
			return 1;
		}
		const described = describeStartupError(error, paths);
		if (isConfigFatal(error) && options.managedBy === "service")
			described.message += ` The login service will not retry on its own: fix this, then run "servicenow-mcp companion install" to start it again.`;
		logger.error({ code: described.code }, described.message);
		// Not recorded: an unsafe home (nothing is written to it), and losing the
		// home to a running companion (not a failure of this home).
		if (!(error instanceof UnsafeHomeError) && !(error instanceof HomeLockedError))
			await writeStartupError(paths.startupError, described);
		process.stderr.write(`Companion failed to start: ${described.message}\n`);
		return isConfigFatal(error) ? fatalExitCode(options) : 1;
	}

	process.stderr.write(
		`servicenow-mcp companion listening on ${handle.url} (pid ${process.pid})\n`
	);
	const stop = () => void handle.close();
	const signals =
		options.handleSignals !== false ? (["SIGINT", "SIGTERM", "SIGHUP"] as const) : [];
	for (const signal of signals) process.once(signal, stop);
	await handle.closed;
	for (const signal of signals) process.off(signal, stop);
	return handle.restartRequested && options.managedBy === "service" ? RESTART_EXIT_CODE : 0;
}
