/**
 * `companion install` / `uninstall`: start the companion at login so captures
 * work while no MCP client is running.
 *
 *   macOS   ~/Library/LaunchAgents/io.github.yadav-prakhar.servicenow-mcp.companion.plist (launchctl)
 *   Linux   ~/.config/systemd/user/servicenow-mcp-companion.service (systemctl --user)
 *   Windows (experimental, best effort) a per-user Startup-folder launcher,
 *           %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\servicenow-mcp-companion.cmd,
 *           which needs no elevation, runs minimized and restarts the
 *           companion when it exits for an upgrade (exit code 75)
 *
 * File generation is pure. The command points at an absolute node + the
 * installed script when servicenow-mcp is installed globally (or run from a
 * checkout). Otherwise (an npx cache, a project-local node_modules) it runs
 * npx with `@py-element/servicenow-mcp@latest`, the same tag the MCP uses,
 * so the service stays up to date; the trade-off (a login service that
 * follows the npm `latest` tag) is described in SECURITY.md.
 *
 * Node: process.execPath inside a versioned directory (Homebrew Cellar, nvm,
 * fnm, asdf, mise, volta) disappears on upgrade, so a stable symlink on PATH
 * that resolves to the same binary (e.g. /opt/homebrew/bin/node) is used.
 *
 * Darwin and Linux paths are built with path.posix and Windows paths with
 * path.win32, whatever the host, so plans are the same on every CI runner.
 */
import { execFile as execFileCallback } from "node:child_process";
import { realpathSync, promises as fsp } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { LAUNCHD_LABEL, NPM_PACKAGE, SYSTEMD_UNIT_NAME } from "./constants.js";

/** Exit code a companion uses when it shuts down to be restarted (EX_TEMPFAIL). */
export const RESTART_EXIT_CODE = 75;

/**
 * Exit code for a startup failure that retrying cannot fix (the key cannot be
 * produced, an unsafe home: EX_CONFIG). systemd does not restart on it
 * (RestartPreventExitStatus) and the Windows launcher only loops on 75.
 * launchd cannot filter exit codes, so under launchd the companion exits 0
 * for these instead (see run.ts). `companion restart` starts it again.
 */
export const FATAL_CONFIG_EXIT_CODE = 78;

export const WINDOWS_LAUNCHER_NAME = "servicenow-mcp-companion.cmd";

export interface ServiceCommand {
	program: string;
	args: string[];
	/** "script": node + installed script; "npx": npx @latest (not a global install). */
	kind: "script" | "npx";
}

/** Environment variables a service inherits from the installing shell. */
export const FORWARDED_ENV = [
	"SNC_COMPANION_HOME",
	"SNC_COMPANION_KEYCHAIN",
	"SNC_COMPANION_PORT",
	"XDG_DATA_HOME",
	"XDG_STATE_HOME",
	"LOG_LEVEL"
] as const;

const pathApiFor = (platform: NodeJS.Platform) => (platform === "win32" ? path.win32 : path.posix);

export function isNpxCachePath(scriptPath: string): boolean {
	return /[\\/]_npx[\\/]/.test(scriptPath);
}

/** A global npm/pnpm/yarn/volta install, which survives until the user removes it. */
export function isGlobalInstallPath(scriptPath: string): boolean {
	const p = scriptPath.replace(/\\/g, "/");
	return (
		/\/lib\/node_modules\//.test(p) ||
		/\/npm\/node_modules\//i.test(p) ||
		/\/pnpm\/global\//.test(p) ||
		/\/yarn\/global\//.test(p) ||
		/\/\.volta\/tools\/image\/packages\//.test(p)
	);
}

/** Whether the service must run npx @latest instead of the script itself. */
export function needsNpx(scriptPath: string): boolean {
	if (isNpxCachePath(scriptPath)) return true;
	if (isGlobalInstallPath(scriptPath)) return false;
	// Inside some project's node_modules: that directory can change or vanish.
	return /[\\/]node_modules[\\/]/.test(scriptPath);
}

const VERSIONED_NODE = [
	/\/Cellar\/node(@[^/]+)?\/[^/]+\//,
	/\/\.nvm\/versions\/node\/[^/]+\//,
	/\/fnm\/node-versions\/[^/]+\//,
	/\/\.asdf\/installs\/nodejs\/[^/]+\//,
	/\/mise\/installs\/node\/[^/]+\//,
	/\/\.volta\/tools\/image\/node\/[^/]+\//
];

/** A node binary inside a per-version directory that an upgrade removes. */
export function isVersionedNodePath(execPath: string): boolean {
	const p = execPath.replace(/\\/g, "/");
	return VERSIONED_NODE.some((re) => re.test(p));
}

/**
 * A stable path for the running node: process.execPath unless it is
 * versioned and a non-versioned `node` on PATH (or in the usual Homebrew and
 * /usr/local locations) resolves to the same binary.
 */
export function stableNodePath(
	execPath: string,
	deps: {
		platform?: NodeJS.Platform;
		pathEnv?: string;
		realpath?: (file: string) => string | null;
	} = {}
): string {
	const platform = deps.platform ?? process.platform;
	if (platform === "win32" || !isVersionedNodePath(execPath)) return execPath;
	const realpath =
		deps.realpath ??
		((file: string) => {
			try {
				return realpathSync(file);
			} catch {
				return null;
			}
		});
	const target = realpath(execPath) ?? execPath;
	const dirs = [
		...(deps.pathEnv ?? process.env.PATH ?? "").split(":").filter(Boolean),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin"
	];
	for (const dir of dirs) {
		const candidate = path.posix.join(dir, "node");
		if (isVersionedNodePath(candidate)) continue;
		if (realpath(candidate) === target) return candidate;
	}
	return execPath;
}

export function resolveServiceCommand(input: {
	execPath: string;
	scriptPath: string;
	platform?: NodeJS.Platform;
	port?: number;
	/** Map process.execPath to a stable node path (default: stableNodePath). */
	resolveNode?: (execPath: string) => string;
}): ServiceCommand {
	const platform = input.platform ?? process.platform;
	const pathApi = pathApiFor(platform);
	const node = (input.resolveNode ?? ((p: string) => stableNodePath(p, { platform })))(
		input.execPath
	);
	const tail = ["companion", "start", "--foreground", "--managed-by", "service"];
	if (input.port !== undefined) tail.push("--port", String(input.port));
	if (needsNpx(input.scriptPath)) {
		const npx = pathApi.join(pathApi.dirname(node), platform === "win32" ? "npx.cmd" : "npx");
		return { program: npx, args: ["-y", `${NPM_PACKAGE}@latest`, ...tail], kind: "npx" };
	}
	return {
		program: node,
		args: [pathApi.resolve(input.scriptPath), ...tail],
		kind: "script"
	};
}

export function forwardedEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const result: Record<string, string> = {};
	for (const name of FORWARDED_ENV) {
		const value = env[name];
		if (value) result[name] = value;
	}
	return result;
}

const xml = (value: string) =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

export function launchdPlist(
	command: ServiceCommand,
	options: { logDir: string; env?: Record<string, string>; pathEnv?: string }
): string {
	const argv = [command.program, ...command.args]
		.map((a) => `\t\t<string>${xml(a)}</string>`)
		.join("\n");
	const env = { ...(options.env ?? {}), ...(options.pathEnv ? { PATH: options.pathEnv } : {}) };
	const envXml = Object.entries(env)
		.map(([k, v]) => `\t\t<key>${xml(k)}</key>\n\t\t<string>${xml(v)}</string>`)
		.join("\n");
	const logFile = path.posix.join(options.logDir, "companion.service.log");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${LAUNCHD_LABEL}</string>
	<key>ProgramArguments</key>
	<array>
${argv}
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>30</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>${xml(logFile)}</string>
	<key>StandardErrorPath</key>
	<string>${xml(logFile)}</string>
	<key>EnvironmentVariables</key>
	<dict>
${envXml}
	</dict>
</dict>
</plist>
`;
}

/** Quote one ExecStart/Environment word for systemd. */
export function systemdQuote(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

/**
 * A user unit. No After=default.target: default.target Wants= this unit and
 * so is implicitly ordered after it, and the reverse order would be a cycle.
 * Restart=on-failure also covers the upgrade restart (exit 75); a startup
 * failure that retrying cannot fix (exit 78) is not restarted.
 */
export function systemdUnit(
	command: ServiceCommand,
	options: { env?: Record<string, string>; pathEnv?: string } = {}
): string {
	const env = { ...(options.env ?? {}), ...(options.pathEnv ? { PATH: options.pathEnv } : {}) };
	const envLines = Object.entries(env)
		.map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`)
		.join("\n");
	return `[Unit]
Description=servicenow-mcp companion (local credential store for the browser extension)

[Service]
Type=simple
ExecStart=${[command.program, ...command.args].map(systemdQuote).join(" ")}
Restart=on-failure
RestartSec=10
RestartPreventExitStatus=${FATAL_CONFIG_EXIT_CODE}
${envLines}

[Install]
WantedBy=default.target
`;
}

/** Quote one argument for a Windows command line (CommandLineToArgvW rules). */
export function windowsQuote(value: string): string {
	if (value && !/[\s"]/.test(value)) return value;
	return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/** cmd.exe treats these specially even inside quotes; double the percent sign. */
const cmdEscape = (value: string) => value.replace(/%/g, "%%");

/**
 * The Windows Startup-folder launcher (experimental). Run at login, it
 * re-launches itself minimized and then runs the companion in a loop that
 * only repeats after an upgrade restart (exit 75), with a short pause.
 */
export function windowsLauncher(
	command: ServiceCommand,
	options: { env?: Record<string, string>; pathEnv?: string } = {}
): string {
	const env = { ...(options.env ?? {}), ...(options.pathEnv ? { PATH: options.pathEnv } : {}) };
	const setLines = Object.entries(env).map(([k, v]) => `set "${k}=${cmdEscape(v)}"`);
	const commandLine = [command.program, ...command.args]
		.map(windowsQuote)
		.map(cmdEscape)
		.join(" ");
	return [
		"@echo off",
		'rem servicenow-mcp companion launcher, written by "servicenow-mcp companion install" (experimental).',
		'rem Remove it with "servicenow-mcp companion uninstall".',
		'if not "%~1"=="run" (',
		'\tstart "servicenow-mcp companion" /min "%ComSpec%" /d /c ""%~f0" run"',
		"\texit /b 0",
		")",
		"setlocal",
		...setLines,
		":loop",
		`${command.kind === "npx" ? "call " : ""}${commandLine}`,
		`if "%ERRORLEVEL%"=="${RESTART_EXIT_CODE}" (`,
		"\ttimeout /t 2 /nobreak >nul",
		"\tgoto loop",
		")",
		"endlocal",
		""
	].join("\r\n");
}

export interface ServiceDeps {
	platform?: NodeJS.Platform;
	homedir?: string;
	env?: NodeJS.ProcessEnv;
	uid?: number;
	execFile?: (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
	writeFile?: (file: string, data: string) => Promise<void>;
	removeFile?: (file: string) => Promise<void>;
	/** Create a directory (recursive, 0700); used for the launchd log directory. */
	makeDir?: (dir: string) => Promise<void>;
	sleep?: (ms: number) => Promise<void>;
	logDir?: string;
}

export interface PlanCommand {
	file: string;
	args: string[];
	ignoreFailure?: boolean;
	/** Retry this many times after a failure (1 s apart), e.g. bootstrap right after bootout. */
	retries?: number;
}

export interface ServicePlan {
	platform: NodeJS.Platform;
	/** Path of the generated (install) or removed (uninstall) file. */
	file: string | null;
	contents: string | null;
	/** Directories created (0700) before anything runs. */
	dirs?: string[];
	/** Run after the file is written (install) or before it is removed (uninstall). */
	commands: PlanCommand[];
	/** Run after the file is removed (uninstall only), e.g. systemctl daemon-reload. */
	postCommands?: PlanCommand[];
}

const defaultExecFile = (file: string, args: string[]) =>
	new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
		execFileCallback(file, args, { windowsHide: true }, (error, stdout, stderr) =>
			error
				? reject(Object.assign(error, { stderr }))
				: resolve({ stdout: String(stdout), stderr: String(stderr) })
		);
	});

export function serviceFilePath(
	platform: NodeJS.Platform,
	homedir: string,
	env: NodeJS.ProcessEnv = process.env
): string {
	if (platform === "darwin")
		return path.posix.join(homedir, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
	if (platform === "win32") {
		const appData = env.APPDATA?.trim() || path.win32.join(homedir, "AppData", "Roaming");
		return path.win32.join(
			appData,
			"Microsoft",
			"Windows",
			"Start Menu",
			"Programs",
			"Startup",
			WINDOWS_LAUNCHER_NAME
		);
	}
	const config = env.XDG_CONFIG_HOME?.trim() || path.posix.join(homedir, ".config");
	return path.posix.join(config, "systemd", "user", SYSTEMD_UNIT_NAME);
}

const launchdDomain = (deps: ServiceDeps) => `gui/${deps.uid ?? process.getuid?.() ?? 0}`;

/** What `companion install` will write and run. Pure. */
export function planInstall(
	command: ServiceCommand,
	deps: ServiceDeps & { logDir: string }
): ServicePlan {
	const platform = deps.platform ?? process.platform;
	const homedir = deps.homedir ?? os.homedir();
	const env = deps.env ?? process.env;
	const file = serviceFilePath(platform, homedir, env);
	const forwarded = forwardedEnv(env);
	const pathEnv = command.kind === "npx" ? env.PATH : undefined;
	if (platform === "darwin") {
		const domain = launchdDomain(deps);
		return {
			platform,
			file,
			// launchd does not create the directories of StandardOutPath/StandardErrorPath.
			dirs: [deps.logDir],
			contents: launchdPlist(command, { logDir: deps.logDir, env: forwarded, pathEnv }),
			commands: [
				{
					file: "launchctl",
					args: ["bootout", `${domain}/${LAUNCHD_LABEL}`],
					ignoreFailure: true
				},
				// Right after a bootout, bootstrap can fail with "Input/output error".
				{ file: "launchctl", args: ["bootstrap", domain, file], retries: 2 }
			]
		};
	}
	if (platform === "win32") {
		return {
			platform,
			file,
			contents: windowsLauncher(command, { env: forwarded, pathEnv }),
			commands: [{ file: "cmd.exe", args: ["/d", "/c", file], ignoreFailure: true }]
		};
	}
	return {
		platform,
		file,
		contents: systemdUnit(command, { env: forwarded, pathEnv }),
		commands: [
			{ file: "systemctl", args: ["--user", "daemon-reload"] },
			{ file: "systemctl", args: ["--user", "enable", "--now", SYSTEMD_UNIT_NAME] }
		]
	};
}

/** What `companion uninstall` will run and remove. Pure. */
export function planUninstall(deps: ServiceDeps = {}): ServicePlan {
	const platform = deps.platform ?? process.platform;
	const homedir = deps.homedir ?? os.homedir();
	const file = serviceFilePath(platform, homedir, deps.env ?? process.env);
	if (platform === "darwin") {
		return {
			platform,
			file,
			contents: null,
			commands: [
				{
					file: "launchctl",
					args: ["bootout", `${launchdDomain(deps)}/${LAUNCHD_LABEL}`],
					ignoreFailure: true
				}
			]
		};
	}
	if (platform === "win32") {
		// The running companion is stopped over its API by the CLI; removing
		// the launcher keeps it from starting at the next login.
		return { platform, file, contents: null, commands: [] };
	}
	return {
		platform,
		file,
		contents: null,
		commands: [
			{
				file: "systemctl",
				args: ["--user", "disable", "--now", SYSTEMD_UNIT_NAME],
				ignoreFailure: true
			}
		],
		postCommands: [
			{ file: "systemctl", args: ["--user", "daemon-reload"], ignoreFailure: true }
		]
	};
}

/** Restart an installed service in place (`companion restart` of a service-managed companion). Pure. */
export function planRestart(deps: ServiceDeps = {}): ServicePlan {
	const platform = deps.platform ?? process.platform;
	if (platform === "darwin") {
		return {
			platform,
			file: null,
			contents: null,
			commands: [
				{
					file: "launchctl",
					args: ["kickstart", "-k", `${launchdDomain(deps)}/${LAUNCHD_LABEL}`]
				}
			]
		};
	}
	if (platform === "win32") {
		// No service manager: start the launcher again (a running companion keeps the port).
		const file = serviceFilePath(
			platform,
			deps.homedir ?? os.homedir(),
			deps.env ?? process.env
		);
		return {
			platform,
			file: null,
			contents: null,
			commands: [{ file: "cmd.exe", args: ["/d", "/c", file], ignoreFailure: true }]
		};
	}
	return {
		platform,
		file: null,
		contents: null,
		commands: [{ file: "systemctl", args: ["--user", "restart", SYSTEMD_UNIT_NAME] }]
	};
}

export async function restartService(deps: ServiceDeps = {}): Promise<ServicePlan> {
	const plan = planRestart(deps);
	await runPlan(plan, deps, false);
	return plan;
}

/** Why a service cannot be installed from this environment, or null. */
export function installBlocker(
	command: ServiceCommand,
	env: NodeJS.ProcessEnv = process.env
): string | null {
	if (env.SNC_COMPANION_KEY || env.SNC_COMPANION_PASSPHRASE) {
		return (
			"SNC_COMPANION_KEY / SNC_COMPANION_PASSPHRASE are set in this shell, but a login service does not see " +
			"them and could not decrypt the store. Unset them (the keychain or key file is used instead) before installing."
		);
	}
	if (command.kind === "npx" && !command.program) return "Could not locate npx next to node.";
	return null;
}

async function runCommands(commands: PlanCommand[], deps: ServiceDeps): Promise<void> {
	const run = deps.execFile ?? defaultExecFile;
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	for (const command of commands) {
		for (let attempt = 0; ; attempt++) {
			try {
				await run(command.file, command.args);
				break;
			} catch (error) {
				if (attempt < (command.retries ?? 0)) {
					await sleep(1000);
					continue;
				}
				if (command.ignoreFailure) break;
				const stderr = (error as { stderr?: string }).stderr?.trim();
				throw new Error(
					`${command.file} ${command.args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`
				);
			}
		}
	}
}

async function runPlan(plan: ServicePlan, deps: ServiceDeps, remove: boolean): Promise<void> {
	const makeDir =
		deps.makeDir ??
		(async (dir: string) => {
			await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
		});
	for (const dir of plan.dirs ?? []) await makeDir(dir);
	if (plan.file && plan.contents !== null) {
		const write =
			deps.writeFile ??
			(async (file: string, data: string) => {
				await fsp.mkdir(path.dirname(file), { recursive: true });
				await fsp.writeFile(file, data, { mode: 0o644 });
			});
		await write(plan.file, plan.contents);
	}
	await runCommands(plan.commands, deps);
	if (remove && plan.file) {
		const rm = deps.removeFile ?? ((file: string) => fsp.rm(file, { force: true }));
		await rm(plan.file);
	}
	await runCommands(plan.postCommands ?? [], deps);
}

export async function installService(
	command: ServiceCommand,
	deps: ServiceDeps & { logDir: string }
): Promise<ServicePlan> {
	const blocker = installBlocker(command, deps.env ?? process.env);
	if (blocker) throw new Error(blocker);
	const plan = planInstall(command, deps);
	await runPlan(plan, deps, false);
	return plan;
}

export async function uninstallService(deps: ServiceDeps = {}): Promise<ServicePlan> {
	const plan = planUninstall(deps);
	await runPlan(plan, deps, true);
	return plan;
}

/** Whether a service definition is installed (its file is present). */
export async function serviceInstalled(deps: ServiceDeps = {}): Promise<boolean> {
	const platform = deps.platform ?? process.platform;
	const file = serviceFilePath(platform, deps.homedir ?? os.homedir(), deps.env ?? process.env);
	return fsp.stat(file).then(
		() => true,
		() => false
	);
}
