import { describe, expect, it } from "vitest";
import { isUnsetEnvValue, readEnv, sanitizeServerEnv } from "./env.js";

describe("isUnsetEnvValue", () => {
	it("treats absent, empty, blank and unexpanded plugin placeholders as unset", () => {
		for (const value of [undefined, null, "", "   ", "${user_config.snc_base_url}", " ${user_config.SNC_USER_2} "]) {
			expect(isUnsetEnvValue(value), JSON.stringify(value)).toBe(true);
		}
	});

	it("keeps real values, including ones that merely contain a placeholder", () => {
		for (const value of ["https://acme.service-now.com", "false", "0", "${HOME}", "${user_config.a-b}", "x${user_config.a}", "$user_config.a"]) {
			expect(isUnsetEnvValue(value), value).toBe(false);
		}
	});
});

describe("readEnv", () => {
	it("returns undefined for unset values and the raw value otherwise", () => {
		const env = { A: "", B: "${user_config.b}", C: "value" };
		expect(readEnv("A", env)).toBeUndefined();
		expect(readEnv("B", env)).toBeUndefined();
		expect(readEnv("C", env)).toBe("value");
		expect(readEnv("D", env)).toBeUndefined();
	});
});

describe("sanitizeServerEnv", () => {
	it("deletes unset SNC_* and LOG_LEVEL values and leaves everything else alone", () => {
		const env: NodeJS.ProcessEnv = {
			SNC_BASE_URL: "",
			SNC_USER: "${user_config.snc_user}",
			SNC_PASS: "secret",
			SNC_COMPANION_HOME: "  ",
			LOG_LEVEL: "${user_config.log_level}",
			HOME: "",
			OTHER: "${user_config.other}"
		};
		expect(sanitizeServerEnv(env).sort()).toEqual(["LOG_LEVEL", "SNC_BASE_URL", "SNC_COMPANION_HOME", "SNC_USER"]);
		expect(env).toEqual({ SNC_PASS: "secret", HOME: "", OTHER: "${user_config.other}" });
	});
});
