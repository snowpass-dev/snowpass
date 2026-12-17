/**
 * XDG / platform-aware state directory resolution.
 * Pure path math, no I/O.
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

export function getTelemetryDir(): string {
	return path.join(getStateDir("snowpass"), "telemetry");
}
