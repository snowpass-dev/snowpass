/**
 * Open an instance URL in a browser, without a shell.
 *
 * SNC_BROWSER picks the browser the MCP Connector for ServiceNow extension is
 * installed in: on macOS it is an application name or path for
 * `open -a <app> <url>` (e.g. "Google Chrome", "Brave Browser"); elsewhere it
 * is an executable run as `<SNC_BROWSER> <url>`. Unset, the OS default browser
 * is used. The URL is always one argv entry (spawn, no shell).
 */
import { spawn } from "node:child_process";
import { browserOpenArgs } from "@utils/browserUrl.js";

export function browserCommand(
	url: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform
): [string, string[]] {
	// Validates the URL (http(s), plain DNS host) whatever browser is chosen.
	const [defaultFile, defaultArgs] = browserOpenArgs(url);
	const href = defaultArgs[defaultArgs.length - 1];
	const browser = env.SNC_BROWSER?.trim();
	if (!browser) {
		if (platform === process.platform) return [defaultFile, defaultArgs];
		if (platform === "darwin") return ["open", [href]];
		if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", href]];
		return ["xdg-open", [href]];
	}
	if (platform === "darwin") return ["open", ["-a", browser, href]];
	return [browser, [href]];
}

/**
 * Open `url`. Resolves once the browser command has started (a browser binary
 * started directly may run for as long as the browser does, so its exit is not
 * awaited); rejects when it cannot be started.
 */
export function openInBrowser(url: string): Promise<void> {
	const [file, args] = browserCommand(url);
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
			shell: false
		});
		child.once("error", reject);
		child.once("spawn", () => {
			child.unref();
			resolve();
		});
	});
}
