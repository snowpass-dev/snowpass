/**
 * Pre-flight checks for the session_timeout_one_day prompt arguments.
 *
 * Runs in prompts/get before the prompt text is returned, so unusable
 * arguments are refused without the instructions ever reaching the model.
 */

/** A refusal of the prompt arguments. The message is safe to show to the caller. */
export class PromptArgumentError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PromptArgumentError";
	}
}

type PromptArguments = Record<string, string | undefined>;

function originOrNull(raw: string): string | null {
	try {
		const url = new URL(raw);
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
	} catch {
		return null;
	}
}

/** Throws PromptArgumentError when the arguments are unusable. */
export function validateSessionTimeoutArguments(args: PromptArguments): void {
	const requested = args.instance_url?.trim();
	if (requested && !originOrNull(requested)) {
		throw new PromptArgumentError(
			"instance_url must be an http or https URL, for example https://<host>.service-now.com."
		);
	}

	const minutes = args.target_minutes?.trim();
	if (minutes && !/^[1-9]\d*$/.test(minutes)) {
		throw new PromptArgumentError("target_minutes must be a positive whole number of minutes.");
	}

	const apply = args.apply?.trim();
	if (apply && apply !== "true" && apply !== "false") {
		throw new PromptArgumentError('apply must be "true" or "false".');
	}
}
