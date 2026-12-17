/**
 * Service file generation (launchd / systemd / Windows Startup launcher) and the install and
 * uninstall plans. Everything here is pure or runs against injected fakes:
 * nothing is written to ~/Library/LaunchAgents and launchctl is never run.
 */
import { describe, expect, it, vi } from "vitest";
import {
	installBlocker,
	installService,
	isNpxCachePath,
	launchdPlist,
	planInstall,
	planUninstall,
	needsNpx,
	resolveServiceCommand,
	serviceFilePath,
	stableNodePath,
	systemdQuote,
	systemdUnit,
	uninstallService,
	windowsLauncher,
	windowsQuote
} from "./service.js";

const scriptCommand = resolveServiceCommand({ execPath: "/opt/node/bin/node", scriptPath: "/opt/lib/servicenow-mcp/dist/index.js", platform: "darwin" });

describe("resolveServiceCommand", () => {
	it("runs the installed script with the absolute node", () => {
		expect(scriptCommand).toEqual({
			program: "/opt/node/bin/node",
			args: ["/opt/lib/servicenow-mcp/dist/index.js", "companion", "start", "--foreground", "--managed-by", "service"],
			kind: "script"
		});
		expect(resolveServiceCommand({ execPath: "/n/node", scriptPath: "/s.js", port: 47611, platform: "linux" }).args.slice(-2)).toEqual(["--port", "47611"]);
	});

	it("uses npx @latest when the script lives in an npx cache", () => {
		const scriptPath = "/Users/me/.npm/_npx/abc123/node_modules/@py-element/servicenow-mcp/dist/index.js";
		expect(isNpxCachePath(scriptPath)).toBe(true);
		expect(resolveServiceCommand({ execPath: "/opt/node/bin/node", scriptPath, platform: "darwin" })).toEqual({
			program: "/opt/node/bin/npx",
			args: ["-y", "@py-element/servicenow-mcp@latest", "companion", "start", "--foreground", "--managed-by", "service"],
			kind: "npx"
		});
		const win = resolveServiceCommand({
			execPath: "C:\\Program Files\\nodejs\\node.exe",
			scriptPath: "C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\x\\dist\\index.js",
			platform: "win32"
		});
		expect(win.program).toBe("C:\\Program Files\\nodejs\\npx.cmd");
	});

	it("runs a global install directly, and npx @latest for anything in a project's node_modules", () => {
		expect(needsNpx("/usr/local/lib/node_modules/@py-element/servicenow-mcp/dist/index.js")).toBe(false);
		expect(needsNpx("C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@yadav-prakhar\\servicenow-mcp\\dist\\index.js")).toBe(false);
		expect(needsNpx("/Users/me/src/servicenow-mcp/dist/index.js")).toBe(false);
		expect(needsNpx("/Users/me/project/node_modules/@py-element/servicenow-mcp/dist/index.js")).toBe(true);
	});

	it("replaces a versioned Homebrew/nvm node with a stable symlink to the same binary", () => {
		const cellar = "/opt/homebrew/Cellar/node/23.1.0/bin/node";
		const links: Record<string, string> = { [cellar]: cellar, "/opt/homebrew/bin/node": cellar, "/usr/local/bin/node": "/usr/local/Cellar/node/22/bin/node" };
		const realpath = (file: string) => links[file] ?? null;
		expect(stableNodePath(cellar, { platform: "darwin", pathEnv: "/usr/local/bin:/opt/homebrew/bin", realpath })).toBe("/opt/homebrew/bin/node");
		const nvm = "/Users/me/.nvm/versions/node/v22.1.0/bin/node";
		expect(stableNodePath(nvm, { platform: "darwin", pathEnv: "/Users/me/.nvm/versions/node/v22.1.0/bin", realpath: (f) => (f === nvm ? nvm : null) })).toBe(nvm);
		expect(stableNodePath("/usr/bin/node", { platform: "linux", realpath: () => { throw new Error("not consulted"); } })).toBe("/usr/bin/node");
		const command = resolveServiceCommand({ execPath: cellar, scriptPath: "/opt/homebrew/lib/node_modules/x/dist/index.js", platform: "darwin", resolveNode: () => "/opt/homebrew/bin/node" });
		expect(command.program).toBe("/opt/homebrew/bin/node");
	});
});

describe("generated files", () => {
	it("writes a launchd plist with the label, argv, KeepAlive on failure and escaped values", () => {
		const plist = launchdPlist(
			{ ...scriptCommand, args: [...scriptCommand.args, "a&b<c>"] },
			{ logDir: "/logs", env: { SNC_COMPANION_HOME: "/h" } }
		);
		expect(plist).toContain("<string>io.github.yadav-prakhar.servicenow-mcp.companion</string>");
		expect(plist).toContain("<string>/opt/node/bin/node</string>");
		expect(plist).toContain("<string>--managed-by</string>\n\t\t<string>service</string>");
		expect(plist).toContain("<string>a&amp;b&lt;c&gt;</string>");
		expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
		expect(plist).toContain("<key>SNC_COMPANION_HOME</key>\n\t\t<string>/h</string>");
		expect(plist).toContain("<string>/logs/companion.service.log</string>");
	});

	it("writes a systemd user unit with quoted words", () => {
		expect(systemdQuote('a "b" $HOME 100%')).toBe('"a \\"b\\" $$HOME 100%%"');
		const unit = systemdUnit(
			{ program: "/usr/bin/node", args: ["/srv/my app/index.js", "companion"], kind: "script" },
			{ env: { SNC_COMPANION_KEYCHAIN: "0" } }
		);
		expect(unit).toContain('ExecStart="/usr/bin/node" "/srv/my app/index.js" "companion"');
		expect(unit).toContain('Environment="SNC_COMPANION_KEYCHAIN=0"');
		expect(unit).toContain("Restart=on-failure");
		// A startup failure retrying cannot fix (exit 78) is not restarted forever.
		expect(unit).toContain("RestartPreventExitStatus=78");
		expect(unit).toContain("WantedBy=default.target");
		// default.target Wants= the unit, so After=default.target would be an ordering cycle.
		expect(unit).not.toContain("After=default.target");
	});

	it("writes a minimized, restart-on-upgrade Windows Startup launcher with Windows quoting", () => {
		expect(windowsQuote("plain")).toBe("plain");
		expect(windowsQuote("C:\\Program Files\\nodejs\\node.exe")).toBe('"C:\\Program Files\\nodejs\\node.exe"');
		expect(windowsQuote('say "hi"')).toBe('"say \\"hi\\""');
		expect(windowsQuote("C:\\dir with space\\")).toBe('"C:\\dir with space\\\\"');
		const launcher = windowsLauncher(
			{ program: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\app\\index.js", "companion", "100%"], kind: "script" },
			{ env: { SNC_COMPANION_HOME: "C:\\h" } }
		);
		const lines = launcher.split("\r\n");
		expect(lines).toContain('set "SNC_COMPANION_HOME=C:\\h"');
		expect(lines).toContain('"C:\\Program Files\\nodejs\\node.exe" C:\\app\\index.js companion 100%%');
		expect(lines).toContain('if "%ERRORLEVEL%"=="75" (');
		expect(launcher).toMatch(/start "servicenow-mcp companion" \/min/);
		expect(windowsLauncher({ program: "C:\\n\\npx.cmd", args: ["-y", "pkg@latest"], kind: "npx" })).toContain("call C:\\n\\npx.cmd -y pkg@latest");
	});

	it("places service files per platform", () => {
		expect(serviceFilePath("darwin", "/Users/me", {})).toBe("/Users/me/Library/LaunchAgents/io.github.yadav-prakhar.servicenow-mcp.companion.plist");
		expect(serviceFilePath("linux", "/home/me", {})).toBe("/home/me/.config/systemd/user/servicenow-mcp-companion.service");
		expect(serviceFilePath("linux", "/home/me", { XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/systemd/user/servicenow-mcp-companion.service");
		expect(serviceFilePath("win32", "C:\\Users\\me", {})).toBe(
			"C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\servicenow-mcp-companion.cmd"
		);
		expect(serviceFilePath("win32", "C:\\Users\\me", { APPDATA: "D:\\roam" })).toBe(
			"D:\\roam\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\servicenow-mcp-companion.cmd"
		);
	});
});

describe("plans", () => {
	it("bootstraps the launch agent in the gui domain and forwards only the allow-listed env", () => {
		const plan = planInstall(scriptCommand, {
			platform: "darwin",
			homedir: "/Users/me",
			uid: 501,
			logDir: "/logs",
			env: { SNC_COMPANION_HOME: "/h", SNC_INSTANCE_URL: "https://x", PATH: "/bin" }
		});
		expect(plan.file).toBe("/Users/me/Library/LaunchAgents/io.github.yadav-prakhar.servicenow-mcp.companion.plist");
		expect(plan.dirs).toEqual(["/logs"]);
		expect(plan.commands).toEqual([
			{ file: "launchctl", args: ["bootout", "gui/501/io.github.yadav-prakhar.servicenow-mcp.companion"], ignoreFailure: true },
			{ file: "launchctl", args: ["bootstrap", "gui/501", plan.file], retries: 2 }
		]);
		expect(plan.contents).toContain("SNC_COMPANION_HOME");
		expect(plan.contents).not.toContain("SNC_INSTANCE_URL");
		expect(plan.contents).not.toContain("<key>PATH</key>");
	});

	it("passes PATH only to npx-based services", () => {
		const npx = { program: "/n/npx", args: ["-y", "pkg@latest"], kind: "npx" as const };
		const plan = planInstall(npx, { platform: "linux", homedir: "/home/me", logDir: "/l", env: { PATH: "/usr/bin" } });
		expect(plan.contents).toContain('Environment="PATH=/usr/bin"');
		expect(plan.commands.map((c) => c.args.join(" "))).toEqual(["--user daemon-reload", "--user enable --now servicenow-mcp-companion.service"]);
	});

	it("uninstalls per platform, ignoring failures", () => {
		expect(planUninstall({ platform: "darwin", homedir: "/Users/me", uid: 501 }).commands).toEqual([
			{ file: "launchctl", args: ["bootout", "gui/501/io.github.yadav-prakhar.servicenow-mcp.companion"], ignoreFailure: true }
		]);
		expect(planUninstall({ platform: "win32", homedir: "C:\\Users\\me" }).commands).toEqual([]);
	});

	it("uninstalls systemd in order: stop+disable, remove the unit, then daemon-reload", async () => {
		const order: string[] = [];
		await uninstallService({
			platform: "linux",
			homedir: "/home/me",
			env: {},
			execFile: async (file, args) => (order.push(`${file} ${args.join(" ")}`), { stdout: "", stderr: "" }),
			removeFile: async (file) => void order.push(`rm ${file}`)
		});
		expect(order).toEqual([
			"systemctl --user disable --now servicenow-mcp-companion.service",
			"rm /home/me/.config/systemd/user/servicenow-mcp-companion.service",
			"systemctl --user daemon-reload"
		]);
	});

	it("creates the launchd log directory before bootstrap, and retries a bootstrap right after bootout", async () => {
		const order: string[] = [];
		let bootstraps = 0;
		await installService(scriptCommand, {
			platform: "darwin",
			homedir: "/Users/me",
			uid: 501,
			logDir: "/logs",
			env: {},
			sleep: async () => undefined,
			makeDir: async (dir) => void order.push(`mkdir ${dir}`),
			writeFile: async (file) => void order.push(`write ${file}`),
			execFile: async (file, args) => {
				order.push(`${file} ${args[0]}`);
				if (args[0] === "bootstrap" && ++bootstraps === 1) throw Object.assign(new Error("x"), { stderr: "5: Input/output error" });
				return { stdout: "", stderr: "" };
			}
		});
		expect(order).toEqual([
			"mkdir /logs",
			"write /Users/me/Library/LaunchAgents/io.github.yadav-prakhar.servicenow-mcp.companion.plist",
			"launchctl bootout",
			"launchctl bootstrap",
			"launchctl bootstrap"
		]);
	});

	it("refuses to install while env keys are set (the service could not decrypt)", () => {
		expect(installBlocker(scriptCommand, { SNC_COMPANION_KEY: "x" })).toMatch(/SNC_COMPANION_KEY/);
		expect(installBlocker(scriptCommand, { SNC_COMPANION_PASSPHRASE: "x" })).toMatch(/PASSPHRASE/);
		expect(installBlocker(scriptCommand, {})).toBeNull();
	});

	it("runs the plan through injected fakes", async () => {
		const execFile = vi.fn(async (file: string, args: string[]) => {
			if (args[0] === "bootout") throw Object.assign(new Error("not loaded"), { stderr: "No such process" });
			return { stdout: "", stderr: "" };
		});
		const writeFile = vi.fn(async () => undefined);
		const removeFile = vi.fn(async () => undefined);
		const makeDir = vi.fn(async () => undefined);
		const deps = { platform: "darwin" as const, homedir: "/Users/me", uid: 501, logDir: "/l", env: {}, execFile, writeFile, removeFile, makeDir };
		const plan = await installService(scriptCommand, deps);
		expect(writeFile).toHaveBeenCalledWith(plan.file, plan.contents);
		expect(execFile).toHaveBeenCalledTimes(2);
		await expect(installService(scriptCommand, { ...deps, env: { SNC_COMPANION_KEY: "k" } })).rejects.toThrow(/SNC_COMPANION_KEY/);

		await uninstallService(deps);
		expect(removeFile).toHaveBeenCalledWith(plan.file);

		execFile.mockRejectedValueOnce(Object.assign(new Error("boom"), { stderr: "denied" }));
		await expect(installService(scriptCommand, { ...deps, platform: "linux", homedir: "/home/me" })).rejects.toThrow(
			"systemctl --user daemon-reload failed: denied"
		);
	});
});
