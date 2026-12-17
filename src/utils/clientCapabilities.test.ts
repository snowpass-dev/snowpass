import { describe, it, expect } from "vitest";
import { clientSupportsSampling, requireSampling } from "./clientCapabilities.js";

describe("clientCapabilities", () => {
	describe("clientSupportsSampling", () => {
		it("should return true when client supports sampling (sampling: {})", () => {
			expect(clientSupportsSampling({ sampling: {} })).toBe(true);
		});

		it("should return true when client supports sampling (sampling: false edge case)", () => {
			expect(clientSupportsSampling({ sampling: false } as never)).toBe(true);
		});

		it("should return false when sampling is undefined", () => {
			expect(clientSupportsSampling({ sampling: undefined })).toBe(false);
		});

		it("should return false when sampling is null", () => {
			expect(clientSupportsSampling({ sampling: null } as never)).toBe(false);
		});

		it("should return false when capabilities are absent (undefined)", () => {
			expect(clientSupportsSampling(undefined)).toBe(false);
		});

		it("should return false when capabilities object is null", () => {
			expect(clientSupportsSampling(null)).toBe(false);
		});
	});

	describe("requireSampling", () => {
		it("should not throw when client supports sampling", () => {
			expect(() => requireSampling({ sampling: {} })).not.toThrow();
		});

		it("should throw Error when client does not support sampling", () => {
			expect(() => requireSampling({})).toThrow(
				"This tool requires MCP sampling, which is not supported by the current client. " +
					"Please use a client that supports sampling (e.g., Claude Desktop, Cursor)."
			);
		});
	});
});
