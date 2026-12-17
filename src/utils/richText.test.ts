import { describe, it, expect } from "vitest";
import {
	RICH_TEXT_FIELDS,
	looksLikeHtml,
	markdownToHtml,
	convertRichTextFields
} from "./richText.js";

describe("RICH_TEXT_FIELDS", () => {
	it("includes the rich-text fields but not short_description", () => {
		expect(RICH_TEXT_FIELDS).toContain("description");
		expect(RICH_TEXT_FIELDS).toContain("acceptance_criteria");
		expect(RICH_TEXT_FIELDS).toContain("u_acceptance_criteria");
		expect(RICH_TEXT_FIELDS).toContain("engineering_details");
		expect(RICH_TEXT_FIELDS).toContain("u_engineering_details");
		expect(RICH_TEXT_FIELDS).not.toContain("short_description");
	});
});

describe("looksLikeHtml", () => {
	it("returns true when value starts with a tag", () => {
		expect(looksLikeHtml("<p>Hello</p>")).toBe(true);
	});

	it("returns true when value contains block-level tags", () => {
		expect(looksLikeHtml("Some text <br>more text")).toBe(true);
		expect(looksLikeHtml("See <a href='x'>link</a>")).toBe(false);
	});

	it("returns false for plain markdown", () => {
		expect(looksLikeHtml("# Heading\n\n- item")).toBe(false);
		expect(looksLikeHtml("**bold** and _italic_")).toBe(false);
	});
});

describe("markdownToHtml", () => {
	it("converts markdown to HTML", () => {
		const html = markdownToHtml("**bold** text");
		expect(html).toBe("<p><strong>bold</strong> text</p>");
	});

	it("converts headings, lists, and links", () => {
		const html = markdownToHtml("- item one\n- item two");
		expect(html).toContain("<ul>");
		expect(html).toContain("<li>item one</li>");
	});

	it("returns HTML input as-is (no double conversion)", () => {
		const input = "<p>Already <strong>HTML</strong></p>";
		expect(markdownToHtml(input)).toBe(input);
	});

	it("returns undefined for empty or whitespace-only input", () => {
		expect(markdownToHtml(undefined)).toBeUndefined();
		expect(markdownToHtml(null)).toBeUndefined();
		expect(markdownToHtml("")).toBeUndefined();
		expect(markdownToHtml("   \n\t ")).toBeUndefined();
	});
});

describe("convertRichTextFields", () => {
	it("converts rich-text fields in the payload", () => {
		const result = convertRichTextFields({
			short_description: "Plain title stays",
			description: "**rich** description",
			acceptance_criteria: "- given\n- when\n- then"
		});

		expect(result.short_description).toBe("Plain title stays");
		expect(result.description).toBe("<p><strong>rich</strong> description</p>");
		expect(result.acceptance_criteria).toContain("<li>");
	});

	it("converts u_ prefixed variants too", () => {
		const result = convertRichTextFields({
			u_acceptance_criteria: "# Criteria",
			u_engineering_details: "plain details"
		});
		expect(result.u_acceptance_criteria).toContain("<h1>");
		expect(result.u_engineering_details).toBe("<p>plain details</p>");
	});

	it("leaves non-rich-text fields untouched", () => {
		const payload = { short_description: "Keep me", priority: "1", story_points: 5 };
		const result = convertRichTextFields(payload);
		expect(result).toEqual(payload);
	});

	it("passes HTML values through without modification", () => {
		const html = "<div><b>existing</b></div>";
		const result = convertRichTextFields({ description: html });
		expect(result.description).toBe(html);
	});

	it("converts only the fields passed in", () => {
		const result = convertRichTextFields(
			{ description: "**plain**", acceptance_criteria: "**rich**" },
			["acceptance_criteria"]
		);
		expect(result.description).toBe("**plain**");
		expect(result.acceptance_criteria).toBe("<p><strong>rich</strong></p>");
	});

	it("returns the payload unchanged for empty/invalid inputs", () => {
		expect(convertRichTextFields(undefined)).toBeUndefined();
		expect(convertRichTextFields({})).toEqual({});
		expect(convertRichTextFields({ description: "" }).description).toBe("");
	});
});
