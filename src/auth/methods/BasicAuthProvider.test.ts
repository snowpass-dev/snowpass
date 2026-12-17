/**
 * BasicAuthProvider unit tests
 */
import { describe, it, expect } from "vitest";
import { BasicAuthProvider } from "./BasicAuthProvider.js";

describe("BasicAuthProvider", () => {
	describe("constructor", () => {
		it("should create an instance with username and password", () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			expect(provider).toBeInstanceOf(BasicAuthProvider);
		});
	});

	describe("getAuthHeaders", () => {
		it("should return Authorization header with base64 encoded credentials", async () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			const headers = await provider.getAuthHeaders();

			// testuser:testpass in base64
			const expectedAuth = Buffer.from("testuser:testpass").toString("base64");
			expect(headers).toEqual({
				Authorization: `Basic ${expectedAuth}`
			});
		});

		it("should handle special characters in credentials", async () => {
			const provider = new BasicAuthProvider("user@domain.com", "p@ss:w0rd!");
			const headers = await provider.getAuthHeaders();

			const expectedAuth = Buffer.from("user@domain.com:p@ss:w0rd!").toString("base64");
			expect(headers).toEqual({
				Authorization: `Basic ${expectedAuth}`
			});
		});

		it("should handle empty username and password", async () => {
			const provider = new BasicAuthProvider("", "");
			const headers = await provider.getAuthHeaders();

			const expectedAuth = Buffer.from(":").toString("base64");
			expect(headers).toEqual({
				Authorization: `Basic ${expectedAuth}`
			});
		});
	});

	describe("isValid", () => {
		it("should return true when both username and password are provided", async () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			const isValid = await provider.isValid();
			expect(isValid).toBe(true);
		});

		it("should return false when username is empty", async () => {
			const provider = new BasicAuthProvider("", "testpass");
			const isValid = await provider.isValid();
			expect(isValid).toBe(false);
		});

		it("should return false when password is empty", async () => {
			const provider = new BasicAuthProvider("testuser", "");
			const isValid = await provider.isValid();
			expect(isValid).toBe(false);
		});

		it("should return false when both are empty", async () => {
			const provider = new BasicAuthProvider("", "");
			const isValid = await provider.isValid();
			expect(isValid).toBe(false);
		});
	});

	describe("getType", () => {
		it("should return 'basic'", () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			expect(provider.getType()).toBe("basic");
		});
	});

	describe("getUsername", () => {
		it("should return the username", () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			expect(provider.getUsername()).toBe("testuser");
		});
	});

	describe("getPassword", () => {
		it("should return the password", () => {
			const provider = new BasicAuthProvider("testuser", "testpass");
			expect(provider.getPassword()).toBe("testpass");
		});
	});
});
