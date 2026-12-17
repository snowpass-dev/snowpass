/**
 * Per-prompt text renderers run by prompts/get after argument validation.
 * Keyed by prompt name; prompts without an entry are returned unchanged.
 * Kept out of the prompt objects so the parity-pinned prompt catalog stays pure data.
 */
import { renderSessionTimeoutPrompt } from "./session_timeout/renderPrompt.js";

export type PromptRenderer = (args: Record<string, string | undefined>) => string;

export const promptRenderers = new Map<string, PromptRenderer>([
	["session_timeout_one_day", renderSessionTimeoutPrompt]
]);
