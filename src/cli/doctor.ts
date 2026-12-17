/**
 * `servicenow-mcp doctor`: read-only checks of everything the browser-capture
 * path needs. Never starts the companion and never prints secrets.
 */
import { existsSync } from "node:fs";
import type { CliIO } from "./io.js";

export type CheckLevel = "ok" | "warn" | "fail" | "info";
export interface Check {
	name: string;
	level: CheckLevel;
	detail: string;
}

export async function runDoctorChecks(): Promise<Check[]> {
	const checks: Check[] = [];
	const add = (name: string, level: CheckLevel, detail: string) =>
		checks.push({ name, level, detail });

	const major = Number(process.versions.node.split(".")[0]);
	add(
		"node",
		major >= 24 ? "ok" : "fail",
		`Node.js ${process.versions.node}${major >= 24 ? "" : " (24 or newer is required)"}`
	);

	const { SERVER_VERSION } = await import("../version.js");
	const { CONTRACT_VERSION } = await import("../companion/constants.js");
	const { companionPaths } = await import("../companion/paths.js");
	const { autostartEnabled, compareVersions } = await import("../companion/spawn.js");
	const { companionEndpoint } = await import("../auth/companionTransport.js");
	const { getCompanionHealth, getCompanionStatus } = await import("../auth/companionClient.js");
	const { keychainEnabled } = await import("../companion/crypto.js");
	const { serviceInstalled } = await import("../companion/service.js");

	const paths = companionPaths();
	const endpoint = companionEndpoint();
	const autostart = autostartEnabled();
	add("home", "info", paths.home);
	add("endpoint", "info", `${endpoint.baseUrl} (from ${endpoint.source})`);

	const health = await getCompanionHealth();
	if (!health) {
		add(
			"companion",
			autostart ? "warn" : "fail",
			autostart
				? "not running; an MCP client starts it when needed (or run: servicenow-mcp companion start)"
				: "not running and SNC_COMPANION_AUTOSTART=false; run: servicenow-mcp companion start"
		);
		const { readStartupErrorSync } = await import("../companion/lock.js");
		const failure = readStartupErrorSync(paths.startupError, 24 * 60 * 60 * 1000);
		if (failure) {
			add(
				"startup",
				"fail",
				`the last start failed (${failure.at}): ${failure.message.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")}`
			);
		}
	} else if (health.contractVersion !== CONTRACT_VERSION) {
		add(
			"companion",
			"fail",
			`running ${health.version} with contract ${health.contractVersion}; this MCP needs contract ${CONTRACT_VERSION}`
		);
	} else {
		const older = compareVersions(health.version, SERVER_VERSION) < 0;
		add(
			"companion",
			older ? "warn" : "ok",
			`running ${health.version} (started by ${health.managedBy ?? "unknown"})${older ? `; older than this MCP (${SERVER_VERSION}): run servicenow-mcp companion restart` : ""}`
		);
	}

	const tokenOverride = !!process.env.SNC_COMPANION_TOKEN?.trim();
	add(
		"token",
		tokenOverride || existsSync(paths.mcpToken) ? "ok" : health ? "fail" : "warn",
		tokenOverride
			? "SNC_COMPANION_TOKEN is set"
			: existsSync(paths.mcpToken)
				? `${paths.mcpToken} present`
				: `${paths.mcpToken} missing (created on first start)`
	);

	if (health) {
		try {
			const status = await getCompanionStatus();
			add("key", "ok", `store key from ${status.keySource}`);
			if (status.storeRecovered) {
				add(
					"store",
					"warn",
					"the store could not be read and was reset; the unreadable file was kept as store.enc.bad-*"
				);
			} else {
				add(
					"store",
					"ok",
					`${status.instanceCount} stored instance${status.instanceCount === 1 ? "" : "s"}`
				);
			}
			add(
				"pairing",
				status.pairings.length > 0 ? "ok" : "warn",
				status.pairings.length > 0
					? `${status.pairings.length} paired extension${status.pairings.length === 1 ? "" : "s"}`
					: "no paired extension; run: servicenow-mcp companion pair"
			);
		} catch (error) {
			add("status", "fail", (error as Error).message);
		}
	}

	if (keychainEnabled()) {
		const { loadNapiKeychain } = await import("../companion/keychain.js");
		const backend = await loadNapiKeychain().catch(() => null);
		add(
			"keychain",
			backend ? "ok" : "warn",
			backend
				? "OS keychain module available"
				: "OS keychain module unavailable; the key is kept in a 0600 file"
		);
	} else {
		add("keychain", "info", "disabled (key kept in a 0600 file or supplied by env)");
	}

	add(
		"autostart",
		"info",
		autostart
			? "on (the MCP starts the companion when needed)"
			: "off (SNC_COMPANION_AUTOSTART=false)"
	);
	const installed = await serviceInstalled().catch(() => false);
	add(
		"service",
		"info",
		installed
			? "login service installed"
			: "no login service (optional: servicenow-mcp companion install)"
	);
	add(
		"browser",
		"info",
		process.env.SNC_BROWSER?.trim()
			? `SNC_BROWSER=${process.env.SNC_BROWSER.trim()}`
			: "OS default browser (set SNC_BROWSER to choose)"
	);
	return checks;
}

export async function runDoctor(io: CliIO, json: boolean): Promise<number> {
	const checks = await runDoctorChecks();
	if (json) io.out(JSON.stringify({ checks }, null, 2));
	else
		for (const c of checks)
			io.out(`${`[${c.level}]`.padEnd(7)} ${c.name.padEnd(10)} ${c.detail}`);
	return checks.some((c) => c.level === "fail") ? 1 : 0;
}
