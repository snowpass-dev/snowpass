/**
 * Renders the session_timeout_one_day prompt text for one prompts/get request.
 *
 * Runs only after validateSessionTimeoutArguments has accepted the arguments.
 * Resolves the defaults server-side and inserts a "Resolved arguments" block
 * right after the heading, so the model reads the values from the response.
 * The rest of the prompt text is returned byte for byte.
 */
import { sessionTimeoutPrompt } from "./sessionTimeoutPrompt.js";

export const SESSION_TIMEOUT_HEADING = "# Session Timeout: Set Session Lifetimes to One Day";

const DEFAULT_TARGET_MINUTES = "1440";
const DEFAULT_APPLY = "false";

type PromptArguments = Record<string, string | undefined>;

/**
 * Makes a value safe to place inside a Markdown code span: backticks become
 * single quotes, and line breaks and other control characters become spaces,
 * so the value cannot close the span or start a new line of instructions.
 */
export function sanitizeCodeSpanValue(value: string): string {
	return value
		.replace(/`/g, "'")
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
		.trim();
}

function originOrRaw(raw: string): string {
	try {
		const url = new URL(raw);
		if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
	} catch {
		// Fall through to the raw value; the validator has already accepted it.
	}
	return raw;
}

/** Returns the prompt text with the resolved arguments inserted after the heading. */
export function renderSessionTimeoutPrompt(args: PromptArguments): string {
	const instanceUrl = args.instance_url?.trim();
	const targetMinutes = args.target_minutes?.trim() || DEFAULT_TARGET_MINUTES;
	const apply = args.apply?.trim() || DEFAULT_APPLY;

	const instanceLine = instanceUrl
		? `\`${sanitizeCodeSpanValue(originOrRaw(instanceUrl))}\``
		: "omitted — the instance configured through `SNOWPASS_BASE_URL` will be used";

	const block = [
		"## Resolved arguments (from prompts/get)",
		"",
		`- \`instance_url\`: ${instanceLine}`,
		`- \`target_minutes\`: \`${sanitizeCodeSpanValue(targetMinutes)}\``,
		`- \`apply\`: \`${sanitizeCodeSpanValue(apply)}\``,
		"",
		"Read these values from the `prompts/get` response, not only from the conversation. If the conversation states different values, ask which to use."
	].join("\n");

	const at = sessionTimeoutPrompt.indexOf(SESSION_TIMEOUT_HEADING);
	if (at === -1) return `${block}\n\n${sessionTimeoutPrompt}`;
	const end = at + SESSION_TIMEOUT_HEADING.length;
	return `${sessionTimeoutPrompt.slice(0, end)}\n\n${block}${sessionTimeoutPrompt.slice(end)}`;
}
