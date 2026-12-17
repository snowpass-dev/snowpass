import { describe, it, expect, afterEach } from "vitest";
import * as os from "os";
import * as path from "path";
import { getStateDir, getTelemetryDir } from "./xdgPaths.js";

function withPlatform(platform: string, fn: () => void) {
	const orig = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	try {
		fn();
	} finally {
		Object.defineProperty(process, "platform", orig);
	}
}

describe("xdgPaths", () => {
	const origXdg = process.env.XDG_STATE_HOME;
	const origLocalAppData = process.env.LOCALAPPDATA;

	afterEach(() => {
		if (origXdg === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = origXdg;
		if (origLocalAppData === undefined) delete process.env.LOCALAPPDATA;
		else process.env.LOCALAPPDATA = origLocalAppData;
	});

	it("POSIX with XDG_STATE_HOME → uses it", () => {
		withPlatform("linux", () => {
			process.env.XDG_STATE_HOME = "/tmp/xdg";
			expect(getStateDir("myapp")).toBe(path.join("/tmp/xdg", "myapp"));
		});
	});

	it("POSIX without XDG_STATE_HOME → ~/.local/state/<app>", () => {
		withPlatform("linux", () => {
			delete process.env.XDG_STATE_HOME;
			expect(getStateDir("myapp")).toBe(path.join(os.homedir(), ".local", "state", "myapp"));
		});
	});

	it("getTelemetryDir() with XDG_STATE_HOME → /tmp/xdg/snowpass/telemetry", () => {
		withPlatform("linux", () => {
			process.env.XDG_STATE_HOME = "/tmp/xdg";
			expect(getTelemetryDir()).toBe(path.join("/tmp/xdg", "snowpass", "telemetry"));
		});
	});

	it("getTelemetryDir() without env var → ~/.local/state/snowpass/telemetry", () => {
		withPlatform("linux", () => {
			delete process.env.XDG_STATE_HOME;
			expect(getTelemetryDir()).toBe(
				path.join(os.homedir(), ".local", "state", "snowpass", "telemetry")
			);
		});
	});

	it("Windows with LOCALAPPDATA → uses it", () => {
		withPlatform("win32", () => {
			process.env.LOCALAPPDATA = "C:\\AppData\\Local";
			const result = getStateDir("snowpass");
			expect(result).toContain("AppData");
			expect(result).toContain("Local");
			expect(result).toContain("snowpass");
		});
	});

	it("Windows without LOCALAPPDATA → <home>/AppData/Local/<app>", () => {
		withPlatform("win32", () => {
			delete process.env.LOCALAPPDATA;
			const result = getStateDir("snowpass");
			expect(result).toContain("AppData");
			expect(result).toContain("Local");
			expect(result).toContain("snowpass");
		});
	});
});
