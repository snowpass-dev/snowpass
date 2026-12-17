/**
 * Argument checks run by prompts/get before a prompt's text is returned.
 * Keyed by prompt name; prompts without an entry are returned unchanged.
 * Kept out of the prompt objects so the prompt catalog stays pure data.
 */
import { validateSessionTimeoutArguments } from "./session_timeout/validateArguments.js";

export type PromptArgumentValidator = (args: Record<string, string | undefined>) => void;

export const promptArgumentValidators = new Map<string, PromptArgumentValidator>([
	["session_timeout_one_day", validateSessionTimeoutArguments]
]);
