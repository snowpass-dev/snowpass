/**
 * MIME type inference unit tests
 */
import { describe, it, expect } from "vitest";
import { inferMimeTypeFromPath, EXTENSION_MIME_TYPES } from "./mimeTypes.js";

describe("inferMimeTypeFromPath", () => {
	describe("known extensions", () => {
		it.each([
			["file.jpg", "image/jpeg"],
			["file.jpeg", "image/jpeg"],
			["file.png", "image/png"],
			["file.gif", "image/gif"],
			["file.pdf", "application/pdf"],
			["file.doc", "application/msword"],
			["file.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
			["file.xls", "application/vnd.ms-excel"],
			["file.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
			["file.txt", "text/plain"],
			["file.csv", "text/csv"],
			["file.json", "application/json"],
			["file.xml", "application/xml"],
			["file.zip", "application/zip"]
		])("should return %s for file with extension %s", (filePath, expectedMime) => {
			expect(inferMimeTypeFromPath(filePath)).toBe(expectedMime);
		});
	});

	describe("case-insensitivity", () => {
		it.each([
			["file.PDF", "application/pdf"],
			["file.Pdf", "application/pdf"],
			["file.PdF", "application/pdf"],
			["file.jpeg", "image/jpeg"],
			["file.JPG", "image/jpeg"],
			["file.PNG", "image/png"]
		])("should handle case-insensitive extension in %s", (filePath, expectedMime) => {
			expect(inferMimeTypeFromPath(filePath)).toBe(expectedMime);
		});
	});

	describe("unknown extension fallback", () => {
		it("should return undefined for unknown extension", () => {
			expect(inferMimeTypeFromPath("file.unknownext")).toBeUndefined();
		});

		it("should return undefined for no extension", () => {
			expect(inferMimeTypeFromPath("filewithoutext")).toBeUndefined();
		});
	});

	describe("empty string input", () => {
		it("should return undefined for empty string", () => {
			expect(inferMimeTypeFromPath("")).toBeUndefined();
		});
	});
});

describe("EXTENSION_MIME_TYPES", () => {
	it("should contain all expected extension mappings", () => {
		const expected: Record<string, string> = {
			".jpg": "image/jpeg",
			".jpeg": "image/jpeg",
			".png": "image/png",
			".gif": "image/gif",
			".pdf": "application/pdf",
			".doc": "application/msword",
			".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			".xls": "application/vnd.ms-excel",
			".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			".txt": "text/plain",
			".csv": "text/csv",
			".json": "application/json",
			".xml": "application/xml",
			".zip": "application/zip"
		};
		expect(EXTENSION_MIME_TYPES).toEqual(expected);
	});

	it("should have exactly 14 entries", () => {
		expect(Object.keys(EXTENSION_MIME_TYPES).length).toBe(14);
	});
});