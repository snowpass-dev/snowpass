import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateSummary, formatEntriesForSummary } from "./summarize.js";

const mockCreateMessage = vi.hoisted(() => vi.fn());
const server = { createMessage: mockCreateMessage } as any;
vi.mock("../../utils/index.js", () => ({
	logger: { info: vi.fn(), error: vi.fn() }
}));

describe("generateSummary", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns response text on happy path", async () => {
		mockCreateMessage.mockResolvedValueOnce({
			content: { type: "text", text: "summary" }
		});
		const result = await generateSummary(server, "some text");
		expect(result).toBe("summary");
	});

	it("uses default maxTokens of 1000 when not specified", async () => {
		mockCreateMessage.mockResolvedValueOnce({
			content: { type: "text", text: "summary" }
		});
		await generateSummary(server, "some text");
		expect(mockCreateMessage).toHaveBeenCalledWith(
			expect.objectContaining({ maxTokens: 1000 })
		);
	});

	it("passes custom maxTokens through", async () => {
		mockCreateMessage.mockResolvedValueOnce({
			content: { type: "text", text: "summary" }
		});
		await generateSummary(server, "some text", { maxTokens: 500 });
		expect(mockCreateMessage).toHaveBeenCalledWith(
			expect.objectContaining({ maxTokens: 500 })
		);
	});

	it("uses custom systemPrompt when provided", async () => {
		mockCreateMessage.mockResolvedValueOnce({
			content: { type: "text", text: "summary" }
		});
		await generateSummary(server, "some text", { systemPrompt: "custom prompt" });
		const callArgs = mockCreateMessage.mock.calls[0][0];
		expect(callArgs.messages[0].content.text).toBe("custom prompt");
	});

	it("throws when response content type is not text", async () => {
		mockCreateMessage.mockResolvedValueOnce({
			content: { type: "image", data: "..." }
		});
		await expect(generateSummary(server, "some text")).rejects.toThrow(
			"Unexpected response type from sampling: image"
		);
	});

	it("re-throws when createMessage rejects", async () => {
		mockCreateMessage.mockRejectedValueOnce(new Error("network failure"));
		await expect(generateSummary(server, "some text")).rejects.toThrow("network failure");
	});
});

describe("formatEntriesForSummary", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns empty string for empty array", () => {
		expect(formatEntriesForSummary([])).toBe("");
	});

	it("returns empty string for null/undefined", () => {
		expect(formatEntriesForSummary(null as any)).toBe("");
		expect(formatEntriesForSummary(undefined as any)).toBe("");
	});

	it("formats a single entry with all fields correctly", () => {
		const entries = [
			{ sys_created_on: "2024-01-15 10:00:00", sys_created_by: "john.doe", value: "Fixed the issue" }
		];
		expect(formatEntriesForSummary(entries)).toBe(
			"[2024-01-15 10:00:00] john.doe:\nFixed the issue"
		);
	});

	it("joins multiple entries with separator", () => {
		const entries = [
			{ sys_created_on: "2024-01-15 10:00:00", sys_created_by: "john.doe", value: "First note" },
			{ sys_created_on: "2024-01-16 11:00:00", sys_created_by: "jane.smith", value: "Second note" }
		];
		expect(formatEntriesForSummary(entries)).toBe(
			"[2024-01-15 10:00:00] john.doe:\nFirst note\n\n---\n\n[2024-01-16 11:00:00] jane.smith:\nSecond note"
		);
	});

	it("falls back to Unknown date when sys_created_on is missing", () => {
		const entries = [
			{ sys_created_on: "", sys_created_by: "john.doe", value: "some note" }
		];
		expect(formatEntriesForSummary(entries)).toBe("[Unknown date] john.doe:\nsome note");
	});

	it("falls back to Unknown when sys_created_by is missing", () => {
		const entries = [
			{ sys_created_on: "2024-01-15 10:00:00", sys_created_by: "", value: "some note" }
		];
		expect(formatEntriesForSummary(entries)).toBe("[2024-01-15 10:00:00] Unknown:\nsome note");
	});

	it("uses empty string for content when value is missing", () => {
		const entries = [
			{ sys_created_on: "2024-01-15 10:00:00", sys_created_by: "john.doe", value: "" }
		];
		expect(formatEntriesForSummary(entries)).toBe("[2024-01-15 10:00:00] john.doe:\n");
	});
});
