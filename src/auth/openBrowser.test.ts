import { describe, expect, it } from "vitest";
import { browserCommand } from "./openBrowser.js";

const URL_ = "https://acme.service-now.com/login.do";

describe("browserCommand", () => {
	it("uses `open -a <app> <url>` for SNC_BROWSER on macOS", () => {
		expect(browserCommand(URL_, { SNC_BROWSER: "Brave Browser" }, "darwin")).toEqual(["open", ["-a", "Brave Browser", URL_]]);
	});

	it("runs SNC_BROWSER as an executable elsewhere, with the URL as one argument", () => {
		expect(browserCommand(URL_, { SNC_BROWSER: "/usr/bin/chromium" }, "linux")).toEqual(["/usr/bin/chromium", [URL_]]);
		expect(browserCommand(URL_, { SNC_BROWSER: "C:\\Chrome\\chrome.exe" }, "win32")).toEqual(["C:\\Chrome\\chrome.exe", [URL_]]);
	});

	it("falls back to the OS default opener", () => {
		expect(browserCommand(URL_, {}, "darwin")[0]).toBe("open");
		expect(browserCommand(URL_, { SNC_BROWSER: "  " }, "linux")).toEqual(["xdg-open", [URL_]]);
	});

	it("validates the URL whatever browser is chosen", () => {
		expect(() => browserCommand("file:///etc/passwd", { SNC_BROWSER: "Safari" }, "darwin")).toThrow();
		expect(() => browserCommand("https://acme.service-now.com/\"; rm x", {}, "linux")).not.toThrow();
		const [, args] = browserCommand("https://acme.service-now.com/a b", { SNC_BROWSER: "x" }, "linux");
		expect(args).toHaveLength(1);
	});
});
