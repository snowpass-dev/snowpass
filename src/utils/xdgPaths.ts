/**
 * XDG / platform-aware directory resolution.
 * Pure path math, no I/O.
 *
 * State (logs, audit, generated tokens):
 *   POSIX   ${XDG_STATE_HOME:-~/.local/state}/<app>
 *   Windows %LOCALAPPDATA%\<app>
 * Config (the optional .env file):
 *   POSIX   ${XDG_CONFIG_HOME:-~/.config}/<app>   (macOS included)
 *   Windows %APPDATA%\<app>
 */
import * as os from "os";
import * as path from "path";

export function getStateDir(appName: string): string {
	if (process.platform === "win32") {
		const localAppData =
			process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
		return path.join(localAppData, appName);
	}
	const xdgState = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
	return path.join(xdgState, appName);
}

export function getConfigDir(appName: string): string {
	if (process.platform === "win32") {
		const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
		return path.join(appData, appName);
	}
	const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	return path.join(xdgConfig, appName);
}
