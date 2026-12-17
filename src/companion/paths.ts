/**
 * Where the companion keeps its files. Pure path math; every function reads
 * the environment when called (never at import), so tests can point
 * SNC_COMPANION_HOME at a temporary directory.
 *
 * Home (override with SNC_COMPANION_HOME):
 *   macOS   ~/Library/Application Support/servicenow-mcp/
 *   Linux   ${XDG_DATA_HOME:-~/.local/share}/servicenow-mcp/
 *   Windows %LOCALAPPDATA%\servicenow-mcp\
 *
 * Logs live in the XDG state directory (getStateDir()/logs), or under the
 * home when SNC_COMPANION_HOME is set, so an overridden home keeps every file
 * the companion writes in one place.
 */
import * as os from "node:os";
import * as path from "node:path";
import { getStateDir } from "../utils/xdgPaths.js";
import { APP_DIR_NAME } from "./constants.js";

export interface CompanionPaths {
	home: string;
	store: string;
	keyFile: string;
	mcpToken: string;
	state: string;
	endpoint: string;
	/** Home lock: one companion per home (pid, port). */
	lock: string;
	/** Last fatal startup error, for the MCP that spawned the companion. */
	startupError: string;
	logsDir: string;
	logFile: string;
}

export function companionHome(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	homedir: string = os.homedir()
): string {
	const override = env.SNC_COMPANION_HOME?.trim();
	if (override) return path.resolve(override);
	if (platform === "darwin") {
		return path.join(homedir, "Library", "Application Support", APP_DIR_NAME);
	}
	if (platform === "win32") {
		const local = env.LOCALAPPDATA || path.join(homedir, "AppData", "Local");
		return path.join(local, APP_DIR_NAME);
	}
	const data = env.XDG_DATA_HOME?.trim() || path.join(homedir, ".local", "share");
	return path.join(data, APP_DIR_NAME);
}

export function companionPaths(env: NodeJS.ProcessEnv = process.env): CompanionPaths {
	const home = companionHome(env);
	const logsDir = env.SNC_COMPANION_HOME?.trim()
		? path.join(home, "logs")
		: path.join(getStateDir(APP_DIR_NAME), "logs");
	return {
		home,
		store: path.join(home, "store.enc"),
		keyFile: path.join(home, "store.key"),
		mcpToken: path.join(home, "mcp.token"),
		state: path.join(home, "state.json"),
		endpoint: path.join(home, "endpoint.json"),
		lock: path.join(home, "companion.lock"),
		startupError: path.join(home, "startup-error.json"),
		logsDir,
		logFile: path.join(logsDir, "companion.log")
	};
}
