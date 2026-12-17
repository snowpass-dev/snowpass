/**
 * The error a tool call gets when it omits instanceUrl and the server has no
 * default instance (SNC_BASE_URL unset). Kept outside config so modules that
 * mock the config still get the real class.
 */
/** Thrown when a tool call omits instanceUrl and no default instance is configured. */
export class NoDefaultInstanceError extends Error {
	readonly code = "no_default_instance";
	constructor() {
		super(
			"No ServiceNow instance was named and no default instance is configured. Pass instanceUrl " +
				'(for example "https://your-instance.service-now.com"; list_instances shows the instances stored ' +
				"by the browser extension), or set SNC_BASE_URL (with SNC_USER/SNC_PASS or OAuth) for a default instance."
		);
		this.name = "NoDefaultInstanceError";
	}
}
