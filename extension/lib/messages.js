/**
 * Human-readable text for every error and capture-failure code, shared by
 * the popup and the badge tooltip. Codes come from the companion's error
 * envelope, from companion.js (client-side checks) and from capture.js.
 */

const TEXT = {
	// Reaching the companion
	unreachable: (p) => `Companion is not running${p.port ? ` on port ${p.port}` : ""}.`,
	timeout: () => "Companion did not answer in time.",
	starting: () => "Companion is still starting. Try again in a moment.",
	companion_untrusted: (p) =>
		`${p.port ? `Port ${p.port}` : "The companion port"} is held by a program that is not your companion. Stop that program, or pair again with your companion.`,
	unauthorized: (p) =>
		`Pairing rejected. Pair again (or another program is using port ${p.port || "the companion port"}).`,
	not_paired: () => "Not paired with a companion.",
	bad_port: () => "The companion port is not valid.",
	bad_response: () =>
		"The companion sent a response this extension does not understand. Update both.",
	contract_mismatch: () => "Companion and extension versions do not match. Update both.",
	http_error: () => "The companion refused the request.",
	rate_limited: () => "The companion is busy. Wait a few seconds and try again.",
	internal_error: () => "Something went wrong. Try again.",

	// Pairing
	pairing_code_invalid: () => "That code was not recognized. Check it, or run pair again.",
	pairing_code_expired: () => "That code has expired. Run pair again for a new one.",
	pairing_rate_limited: () =>
		"Too many wrong codes were tried. Check the code and try again in a moment.",
	origin_rejected: () => "The companion refused this extension.",
	host_rejected: () => "The companion refused the request's address.",
	preflight_rejected: () => "The companion refused the request.",
	forbidden_role: () => "This pairing is not allowed to do that.",

	// Credential requests
	bad_instance: () => "That is not a supported instance address.",
	bad_token: () => "No session token was found.",
	instance_url_invalid: () => "The companion did not accept that instance address.",
	instance_url_required: () => "No instance address was given.",
	credentials_invalid: () => "The companion did not accept the captured session.",
	credentials_required: () => "No session was captured.",
	not_found: () => "The companion has no credentials for that instance.",
	write_failed: () => "Saving to the companion failed.",
	invalid_body: () => "The companion did not accept the request.",
	invalid_json: () => "The companion did not accept the request.",
	payload_too_large: () => "The session data was too large to save.",

	// Capture
	no_token: () => "no session token on the page",
	unauthenticated: () => "not signed in",
	no_access: () => "site access not granted",
	script_failed: () => "the instance page could not be read",
	probe_failed: () => "the instance page could not be read",
	probe_network: () => "the instance did not answer",
	probe_bad_response: () => "the instance sent an unexpected answer",
	origin_changed: () => "the tab moved to another site",
	tab_gone: () => "the tab was closed",
	not_instance: () => "this tab is not an instance page",
	sso_page: () => "finish signing in first",
	incognito: () => "incognito tabs are not supported",
	bad_request: () => "the request was not valid",
	action_expired: () => "the request expired; try again"
};

/**
 * Text for `code`. `port` fills in companion messages. Unknown codes get a
 * generic sentence that still names the code.
 */
export function describeError(code, { port } = {}) {
	if (typeof code === "string" && Object.hasOwn(TEXT, code)) return TEXT[code]({ port });
	if (typeof code === "string" && /^probe_http_\d{3}$/.test(code)) {
		return `the instance answered HTTP ${code.slice(-3)}`;
	}
	if (typeof code === "string" && code.startsWith("credentials_")) {
		return "The companion did not accept the captured session.";
	}
	return `Request failed (${typeof code === "string" && code ? code : "unknown error"}).`;
}

/** A short description of a capture failure reason, for rows and the badge. */
export function describeReason(reason) {
	return describeError(reason);
}
