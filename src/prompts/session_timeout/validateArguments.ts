/**
 * Pre-flight checks for the session_timeout_one_day prompt arguments.
 *
 * Runs in prompts/get before the prompt text is returned, so a request with
 * unusable arguments is refused without the instructions ever reaching the
 * model. The prompt text repeats the shared-instance warning as a backstop.
 */

/** The configured origins the arguments are checked against. */
export interface SessionTimeoutTargets {
	/** SNOWPASS_BASE_URL, the instance used when instance_url is omitted. */
	baseUrl: string;
}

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
export function validateSessionTimeoutArguments(
	args: PromptArguments,
	targets: SessionTimeoutTargets
): void {
	const requested = args.instance_url?.trim();
	if (requested) {
		const origin = originOrNull(requested);
		if (!origin) {
			throw new PromptArgumentError(
				"instance_url must be an http or https URL, for example https://<host>.service-now.com."
			);
		}
	} else if (!targets.baseUrl) {
		throw new PromptArgumentError(
			"instance_url was omitted and no SNOWPASS_BASE_URL is configured, so there is no target instance."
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
