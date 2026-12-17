import { describe, it, expect } from "vitest";
import { SERVER_VERSION } from "./version.js";

describe("SERVER_VERSION", () => {
	it("is a non-empty string", () => {
		expect(SERVER_VERSION).toBeTruthy();
		expect(typeof SERVER_VERSION).toBe("string");
	});

	it("matches semver pattern", () => {
		expect(SERVER_VERSION).toMatch(/^\d+\.\d+\.\d+/);
	});
});
