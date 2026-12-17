/**
 * Error utility unit tests
 */
import { describe, it, expect } from "vitest";
import { getErrorMessage } from "./error.js";

describe("getErrorMessage", () => {
	it("should extract message from Error instance", () => {
		const error = new Error("Test error message");
		expect(getErrorMessage(error)).toBe("Test error message");
	});

	it("should extract message from Error subclass", () => {
		class CustomError extends Error {
			constructor(message: string) {
				super(message);
				this.name = "CustomError";
			}
		}
		const error = new CustomError("Custom error message");
		expect(getErrorMessage(error)).toBe("Custom error message");
	});

	it("should convert string to string", () => {
		expect(getErrorMessage("string error")).toBe("string error");
	});

	it("should convert number to string", () => {
		expect(getErrorMessage(404)).toBe("404");
	});

	it("should convert object to string", () => {
		const obj = { code: "ERR_001", detail: "Something went wrong" };
		expect(getErrorMessage(obj)).toBe("[object Object]");
	});

	it("should handle null", () => {
		expect(getErrorMessage(null)).toBe("null");
	});

	it("should handle undefined", () => {
		expect(getErrorMessage(undefined)).toBe("undefined");
	});

	it("should handle boolean", () => {
		expect(getErrorMessage(false)).toBe("false");
		expect(getErrorMessage(true)).toBe("true");
	});

	it("should handle empty Error message", () => {
		const error = new Error("");
		expect(getErrorMessage(error)).toBe("");
	});

	it("should handle TypeError", () => {
		const error = new TypeError("Cannot read property of undefined");
		expect(getErrorMessage(error)).toBe("Cannot read property of undefined");
	});

	it("should handle SyntaxError", () => {
		const error = new SyntaxError("Unexpected token");
		expect(getErrorMessage(error)).toBe("Unexpected token");
	});
});
