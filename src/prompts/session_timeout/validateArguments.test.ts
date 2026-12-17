/**
 * Argument pre-flight for session_timeout_one_day
 */
import { describe, it, expect } from "vitest";
import { PromptArgumentError, validateSessionTimeoutArguments } from "./validateArguments.js";

const TARGETS = {
	baseUrl: "https://dev12345.service-now.com"
};

function refuse(args: Record<string, string | undefined>, targets = TARGETS): string {
	try {
		validateSessionTimeoutArguments(args, targets);
	} catch (error) {
		expect(error).toBeInstanceOf(PromptArgumentError);
		return (error as Error).message;
	}
	throw new Error("expected the arguments to be refused");
}

describe("validateSessionTimeoutArguments", () => {
	it("accepts an empty argument set", () => {
		expect(() => validateSessionTimeoutArguments({}, TARGETS)).not.toThrow();
	});

	it("accepts a dev instance origin and treats an empty instance_url as omitted", () => {
		expect(() =>
			validateSessionTimeoutArguments({ instance_url: "https://dev99999.service-now.com" }, TARGETS)
		).not.toThrow();
		expect(() => validateSessionTimeoutArguments({ instance_url: "  " }, TARGETS)).not.toThrow();
	});

	it("refuses an omitted instance_url when no SNOWPASS_BASE_URL is configured", () => {
		const message = refuse({}, { baseUrl: "" });
		expect(message).toContain("SNOWPASS_BASE_URL");
	});

	it("refuses a non-http instance_url", () => {
		expect(refuse({ instance_url: "dev12345.service-now.com" })).toContain("http or https");
		expect(refuse({ instance_url: "ftp://dev12345.service-now.com" })).toContain("http or https");
	});

	it("refuses target_minutes that are not positive whole numbers", () => {
		for (const bad of ["0", "-5", "1.5", "abc", "1440m"]) {
			expect(refuse({ target_minutes: bad })).toContain("target_minutes");
		}
	});

	it("accepts a positive whole target_minutes", () => {
		expect(() => validateSessionTimeoutArguments({ target_minutes: "1440" }, TARGETS)).not.toThrow();
	});

	it("refuses apply values other than true or false", () => {
		expect(refuse({ apply: "yes" })).toContain('"true" or "false"');
		expect(refuse({ apply: "1" })).toContain('"true" or "false"');
	});

	it("accepts apply true and false", () => {
		expect(() => validateSessionTimeoutArguments({ apply: "true" }, TARGETS)).not.toThrow();
		expect(() => validateSessionTimeoutArguments({ apply: "false" }, TARGETS)).not.toThrow();
	});
});
