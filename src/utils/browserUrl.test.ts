import { describe, expect, it } from "vitest";
import { CAPTURE_PATH } from "@auth/capturePath.js";
import { assertSafeBrowserUrl, browserOpenArgs, isSafeBrowserOrigin } from "./browserUrl.js";

describe("assertSafeBrowserUrl", () => {
	it.each([
		`https://acme.service-now.com/login.do?sysparm_url=${encodeURIComponent(CAPTURE_PATH)}`,
		`https://acme.service-now.com${CAPTURE_PATH}`,
		"http://localhost:8080"
	])("accepts %s", (url) => {
		expect(assertSafeBrowserUrl(url)).toBe(url);
	});

	it.each([
		"https://x$(id).com",
		'https://a";id;".com',
		"https://a`id`.com",
		"https://a.com/x&calc",
		"https://a.com/x|y",
		"file:///etc/passwd",
		"javascript:alert(1)"
	])("refuses %s", (url) => {
		expect(() => assertSafeBrowserUrl(url)).toThrow(/Refusing to open/);
	});

	it("checks origins with the same rule", () => {
		expect(isSafeBrowserOrigin("https://acme.service-now.com")).toBe(true);
		expect(isSafeBrowserOrigin("https://x$(id).com")).toBe(false);
	});
});

describe("browserOpenArgs", () => {
	it("passes a URL with a query string as one argument, no shell quoting", () => {
		const url = "https://dev12345.service-now.com/nav_to.do?uri=incident.do&sysparm_view=ess";
		const [file, args] = browserOpenArgs(url);
		expect(file).toBeTruthy();
		expect(args[args.length - 1]).toBe(url);
	});

	it.each([
		["darwin", "open", []],
		["win32", "rundll32", ["url.dll,FileProtocolHandler"]],
		["linux", "xdg-open", []]
	])("uses the %s opener", (platform, expectedFile, leadingArgs) => {
		const original = Object.getOwnPropertyDescriptor(process, "platform")!;
		Object.defineProperty(process, "platform", { value: platform });
		try {
			const url = "https://acme.service-now.com/login.do?a=1&b=2";
			expect(browserOpenArgs(url)).toEqual([expectedFile, [...leadingArgs, url]]);
		} finally {
			Object.defineProperty(process, "platform", original);
		}
	});

	it.each([
		"not a url",
		"file:///etc/passwd",
		"javascript:alert(1)",
		'https://x"&calc&".com/',
		"https://x$(id).com/"
	])("refuses %s", (url) => {
		expect(() => browserOpenArgs(url)).toThrow(/Refusing to open/);
	});
});
