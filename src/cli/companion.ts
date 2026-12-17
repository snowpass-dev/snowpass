/**
 * `servicenow-mcp companion <command>`. Every command talks to the companion
 * over its HTTP API with the MCP token; only `start --foreground` runs it.
 */
import { realpathSync } from "node:fs";
import type { CompanionInvocation } from "./args.js";
import type { CliIO } from "./io.js";
import { DEFAULT_COMPANION_PORT, type ManagedBy } from "../companion/constants.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function startPort(invocation: CompanionInvocation): number {
	if (invocation.port !== undefined) return invocation.port;
	const raw = process.env.SNC_COMPANION_PORT?.trim();
	if (raw && /^\d+$/.test(raw) && Number(raw) > 0 && Number(raw) < 65536) return Number(raw);
	return DEFAULT_COMPANION_PORT;
}

const allowHostArgs = (hosts: string[]) => hosts.flatMap((host) => ["--allow-host", host]);

async function version(): Promise<string> {
	return (await import("../version.js")).SERVER_VERSION;
}

/** Wait until /health answers (up) or stops answering (down). */
async function waitForHealth(baseUrl: string, up: boolean, timeoutMs: number): Promise<boolean> {
	const { probeHealth } = await import("../companion/spawn.js");
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const healthy = (await probeHealth(baseUrl, 500)) !== null;
		if (healthy === up) return true;
		if (Date.now() >= deadline) return false;
		await sleep(150);
	}
}

/** Strip control characters before printing values that came from elsewhere. */
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

/** The last recorded startup failure of the companion for this home (a day at most). */
async function lastStartupError() {
	const { readStartupErrorSync } = await import("../companion/lock.js");
	const { companionPaths } = await import("../companion/paths.js");
	return readStartupErrorSync(companionPaths().startupError, 24 * 60 * 60 * 1000);
}

const when = (iso: string | null | undefined) =>
	iso ? iso.replace("T", " ").replace(/\.\d+Z$/, "Z") : "never";

async function startBackground(
	io: CliIO,
	invocation: CompanionInvocation,
	managedBy: ManagedBy
): Promise<number> {
	const { ensureCompanion } = await import("../companion/spawn.js");
	const result = await ensureCompanion({
		version: await version(),
		configPort: invocation.port ?? null,
		forceStart: true,
		managedBy,
		extraArgs: allowHostArgs(invocation.allowHosts)
	});
	if (result.state !== "running") {
		io.err(`Could not start the companion: ${result.reason}`);
		return 1;
	}
	const { health, endpoint } = result;
	io.out(
		result.spawned
			? `Companion started at ${endpoint.baseUrl} (version ${health.version}).`
			: `Companion already running at ${endpoint.baseUrl} (version ${health.version}, started by ${health.managedBy ?? "unknown"}).`
	);
	return 0;
}

async function stop(
	io: CliIO
): Promise<{ code: number; previous: ManagedBy | null; stopped: boolean }> {
	const { companionEndpoint } = await import("../auth/companionTransport.js");
	const { getCompanionHealth, shutdownCompanion } = await import("../auth/companionClient.js");
	const endpoint = companionEndpoint();
	const health = await getCompanionHealth();
	if (!health) {
		io.out(`Companion is not running (${endpoint.baseUrl}).`);
		return { code: 0, previous: null, stopped: false };
	}
	await shutdownCompanion();
	if (!(await waitForHealth(endpoint.baseUrl, false, 5000))) {
		io.err("The companion accepted the shutdown request but is still answering.");
		return { code: 1, previous: health.managedBy, stopped: false };
	}
	return { code: 0, previous: health.managedBy, stopped: true };
}

export async function runCompanionCommand(
	invocation: CompanionInvocation,
	io: CliIO
): Promise<number> {
	if (invocation.port !== undefined) {
		// Flags beat the environment: --port wins over SNC_COMPANION_URL/PORT for every lookup.
		process.env.SNC_COMPANION_URL = `http://127.0.0.1:${invocation.port}`;
		process.env.SNC_COMPANION_PORT = String(invocation.port);
	}
	switch (invocation.command) {
		case "start": {
			// Load .env like the MCP does, so SNC_COMPANION_PORT means the same port to both.
			await import("../config/index.js");
			if (invocation.foreground) {
				const { runCompanionForeground } = await import("../companion/run.js");
				return runCompanionForeground({
					port: startPort(invocation),
					allowHosts: invocation.allowHosts,
					managedBy: invocation.managedBy ?? "manual",
					version: await version(),
					stderrLogs: true
				});
			}
			return startBackground(io, invocation, invocation.managedBy ?? "manual");
		}

		case "stop": {
			process.env.SNC_COMPANION_AUTOSTART = "false";
			const result = await stop(io);
			if (result.stopped) {
				io.out("Companion stopped.");
				if (result.previous === "service") {
					io.out(
						'It was started by the login service and will start again at next login ("companion uninstall" removes the service).'
					);
				} else if (result.previous === "spawn") {
					io.out(
						"An MCP client starts it again when it next needs credentials (SNC_COMPANION_AUTOSTART=false prevents that)."
					);
				}
			}
			return result.code;
		}

		case "restart": {
			const { getCompanionHealth } = await import("../auth/companionClient.js");
			const health = await getCompanionHealth();
			if (health?.managedBy === "service") {
				const { restartService } = await import("../companion/service.js");
				await restartService();
				const { companionEndpoint } = await import("../auth/companionTransport.js");
				const up = await waitForHealth(companionEndpoint().baseUrl, true, 10000);
				io.out(
					up
						? "Login service restarted."
						: "Asked the login service to restart; the companion is not answering yet."
				);
				return up ? 0 : 1;
			}
			const autostart = process.env.SNC_COMPANION_AUTOSTART;
			process.env.SNC_COMPANION_AUTOSTART = "false";
			const stopped = await stop(io);
			if (autostart === undefined) delete process.env.SNC_COMPANION_AUTOSTART;
			else process.env.SNC_COMPANION_AUTOSTART = autostart;
			if (stopped.code !== 0) return stopped.code;
			return startBackground(
				io,
				invocation,
				stopped.previous === "spawn" ? "spawn" : "manual"
			);
		}

		case "status": {
			process.env.SNC_COMPANION_AUTOSTART = "false";
			const { companionEndpoint } = await import("../auth/companionTransport.js");
			const { getCompanionHealth, getCompanionStatus } =
				await import("../auth/companionClient.js");
			const { serviceInstalled } = await import("../companion/service.js");
			const endpoint = companionEndpoint();
			const [health, installed] = await Promise.all([
				getCompanionHealth(),
				serviceInstalled().catch(() => false)
			]);
			let status: Awaited<ReturnType<typeof getCompanionStatus>> | null = null;
			let statusError: string | null = null;
			if (health) {
				try {
					status = await getCompanionStatus();
				} catch (error) {
					statusError = (error as Error).message;
				}
			}
			if (invocation.json) {
				io.out(
					JSON.stringify(
						{
							running: !!health,
							url: endpoint.baseUrl,
							source: endpoint.source,
							version: health?.version ?? null,
							contractVersion: health?.contractVersion ?? null,
							managedBy: health?.managedBy ?? null,
							serviceInstalled: installed,
							...(status ?? {}),
							...(statusError ? { error: statusError } : {})
						},
						null,
						2
					)
				);
				return health ? 0 : 1;
			}
			if (!health) {
				io.out(`Companion: not running (${endpoint.baseUrl})`);
				const failure = await lastStartupError();
				if (failure)
					io.out(`Last start failed (${when(failure.at)}): ${clean(failure.message)}`);
				io.out(`Login service: ${installed ? "installed" : "not installed"}`);
				io.out(
					'Start it with "servicenow-mcp companion start", or let an MCP client start it.'
				);
				return 1;
			}
			io.out(
				`Companion: running at ${endpoint.baseUrl} (version ${health.version}, started by ${health.managedBy ?? "unknown"})`
			);
			if (statusError) io.out(`Status: ${statusError}`);
			if (status) {
				io.out(`Key source: ${status.keySource}`);
				if (status.storeRecovered) {
					io.out(
						"Warning: the store could not be read and was reset; the unreadable file was kept as store.enc.bad-*."
					);
				}
				io.out(`Stored instances: ${status.instanceCount}`);
				io.out(`Paired extensions: ${status.pairings.length}`);
				for (const p of status.pairings) {
					io.out(
						`  ${p.id}  ${p.label ?? "(no label)"}  ${p.extensionOrigin}  paired ${when(p.pairedAt)}, last seen ${when(p.lastSeenAt)}`
					);
				}
				if (status.pairings.length === 0)
					io.out('Run "servicenow-mcp companion pair" to connect the browser extension.');
			}
			io.out(`Login service: ${installed ? "installed" : "not installed"}`);
			return 0;
		}

		case "pair": {
			const { ensureCompanionRunning } = await import("../auth/companionTransport.js");
			const { getPairingState, startPairing } = await import("../auth/companionClient.js");
			const ensured = await ensureCompanionRunning({ forceStart: true });
			if (ensured.state !== "running") {
				io.err(`Could not reach or start the companion: ${ensured.reason}`);
				return 1;
			}
			const pairing = await startPairing(invocation.label ?? null);
			const expires = Date.parse(pairing.expiresAt);
			io.out(`Pairing code: ${pairing.code}`);
			io.out(
				'Open the "MCP Connector for ServiceNow" extension popup, enter the whole code (port-XXXX-XXXX-XXXX) and press Pair.'
			);
			io.out(`The code is valid until ${when(pairing.expiresAt)} and works once.`);
			io.out("Waiting for the extension...");
			for (;;) {
				await sleep(1000);
				const state = await getPairingState(pairing.code);
				if (state === "paired") {
					io.out("Paired");
					return 0;
				}
				if (state === "expired" || Date.now() > expires + 5000) {
					io.err(
						'The pairing code expired or was replaced. Run "servicenow-mcp companion pair" again.'
					);
					return 1;
				}
			}
		}

		case "unpair": {
			const { unpairExtensions } = await import("../auth/companionClient.js");
			const removed = await unpairExtensions(
				invocation.all ? { all: true } : { id: invocation.id! }
			);
			io.out(
				removed === 0
					? "No matching pairing."
					: `Removed ${removed} pairing${removed === 1 ? "" : "s"}.`
			);
			return removed === 0 && !invocation.all ? 1 : 0;
		}

		case "install": {
			const service = await import("../companion/service.js");
			const { companionPaths } = await import("../companion/paths.js");
			const scriptPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
			const command = service.resolveServiceCommand({
				execPath: process.execPath,
				scriptPath,
				port: invocation.port
			});
			const blocker = service.installBlocker(command);
			if (blocker) {
				io.err(blocker);
				return 1;
			}
			// A companion this MCP auto-started holds the port: hand it over to the service.
			process.env.SNC_COMPANION_AUTOSTART = "false";
			const { getCompanionHealth, shutdownCompanion } =
				await import("../auth/companionClient.js");
			const { companionEndpoint } = await import("../auth/companionTransport.js");
			const handOver = async () => {
				const health = await getCompanionHealth();
				if (health && health.managedBy !== "service") {
					await shutdownCompanion().catch(() => undefined);
					await waitForHealth(companionEndpoint().baseUrl, false, 5000);
				}
			};
			await handOver();
			const plan = await service.installService(command, {
				logDir: companionPaths().logsDir
			});
			io.out(`Installed the login service: ${plan.file}`);
			if (process.platform === "win32")
				io.out(
					"(Windows support is experimental: a Startup-folder launcher, no service manager.)"
				);
			io.out(`Command: ${[command.program, ...command.args].join(" ")}`);
			// Another MCP may have auto-started a companion between the stop and the
			// service start; then the service cannot bind. Hand over once more.
			const baseUrl = companionEndpoint().baseUrl;
			let up = await waitForHealth(baseUrl, true, 10000);
			let owner = up ? (await getCompanionHealth())?.managedBy : null;
			if (up && owner !== "service") {
				await handOver();
				await service.restartService().catch(() => undefined);
				up = await waitForHealth(baseUrl, true, 45000);
				owner = up ? (await getCompanionHealth())?.managedBy : null;
			}
			if (up && owner === "service") {
				io.out("The companion is running and will start at every login.");
				return 0;
			}
			io.out(
				up
					? `The service is installed, but a companion started by ${owner ?? "another program"} holds the port; run "servicenow-mcp companion restart".`
					: "The service is installed; the companion is not answering yet (check the logs)."
			);
			return 1;
		}

		case "uninstall": {
			const { uninstallService } = await import("../companion/service.js");
			const plan = await uninstallService();
			io.out(`Removed the login service${plan.file ? ` (${plan.file})` : ""}.`);
			return 0;
		}

		case "list": {
			const { listStoredInstances } = await import("../auth/credentialStoreClient.js");
			const instances = await listStoredInstances();
			if (invocation.json) {
				io.out(JSON.stringify(instances, null, 2));
				return 0;
			}
			if (instances.length === 0) {
				io.out(
					"No stored instances. Sign in to an instance with the browser extension paired."
				);
				return 0;
			}
			for (const i of instances) {
				const credential = i.credentialPresent
					? "credential stored"
					: "signed out (rejected)";
				const verified = i.lastVerification
					? `${i.lastVerification.result} ${when(i.lastVerification.observedAt)}`
					: "not used yet";
				io.out(
					`${i.instanceUrl}  user ${i.userName ?? "unknown"}  ${credential}  last check: ${verified}  captured ${when(i.lastCapturedAt)}`
				);
			}
			return 0;
		}

		case "forget": {
			const { deleteStoredInstance, normalizeOrigin } =
				await import("../auth/credentialStoreClient.js");
			let origin: string;
			try {
				origin = normalizeOrigin(invocation.url!);
			} catch {
				io.err(`Not an instance URL: ${invocation.url}`);
				return 1;
			}
			const deleted = await deleteStoredInstance(origin);
			io.out(deleted ? `Forgot ${origin}.` : `No stored credentials for ${origin}.`);
			return 0;
		}

		case "rotate-key": {
			const { rotateCompanionKey } = await import("../auth/companionClient.js");
			const rotated = await rotateCompanionKey(
				invocation.keyTarget ? { to: invocation.keyTarget } : {}
			);
			if (invocation.keyTarget && rotated.keySource !== invocation.keyTarget) {
				// An older companion ignores --to: never report a move that did not happen.
				io.err(
					`The store was re-encrypted, but its key is still in ${rotated.keySource}, not ${invocation.keyTarget} (the running companion may be older; restart it and try again).`
				);
				return 1;
			}
			io.out(
				`Store re-encrypted with a new key (${rotated.keySource}, key id ${rotated.keyId}).`
			);
			return 0;
		}

		case "reset": {
			process.env.SNC_COMPANION_AUTOSTART = "false";
			const { getCompanionHealth, resetCompanion } =
				await import("../auth/companionClient.js");
			if (!(await getCompanionHealth())) {
				// Not running (for example it refuses to start without its key): reset
				// the files directly, under the home lock.
				const { offlineReset } = await import("../companion/offline.js");
				const { companionPaths } = await import("../companion/paths.js");
				try {
					const result = await offlineReset(companionPaths());
					io.out(
						result.removedStore
							? "The companion is not running; deleted the credential store (every stored credential and pairing) and its key."
							: "The companion is not running and there was no credential store to delete."
					);
					if (result.keptBadFiles.length > 0)
						io.out(
							`Kept ${result.keptBadFiles.length} quarantined store.enc.bad-* file(s); delete them yourself if you no longer need them.`
						);
				} catch (error) {
					io.err(`Could not reset: ${(error as Error).message}`);
					return 1;
				}
				io.out(
					'Run "servicenow-mcp companion pair" to connect the browser extension again.'
				);
				return 0;
			}
			const result = await resetCompanion();
			io.out(
				`Deleted every stored credential and ${result.removedPairings} pairing${result.removedPairings === 1 ? "" : "s"}.`
			);
			io.out('Run "servicenow-mcp companion pair" to connect the browser extension again.');
			return 0;
		}
	}
}
