/**
 * Host permission helpers.
 *
 * `https://*.service-now.com/*` is a required host permission. Any other
 * instance (custom domain, http://localhost) needs an optional grant, which
 * Chrome only allows from a user gesture: call requestOriginAccess as the
 * first statement of a click handler, before any await.
 */

import { BUILT_IN_HOST_SUFFIX } from "./constants.js";

const permissions = () => globalThis.chrome.permissions;

/** Match pattern for an origin. Match patterns carry no port. */
export function originPattern(origin) {
	const url = new URL(origin);
	return `${url.protocol}//${url.hostname}/*`;
}

/** True for origins covered by the required host permission. */
export function isBuiltInOrigin(origin) {
	try {
		const url = new URL(origin);
		return url.protocol === "https:" && url.hostname.endsWith(BUILT_IN_HOST_SUFFIX);
	} catch (_) {
		return false;
	}
}

export function hasOriginAccess(origin) {
	return permissions().contains({ origins: [originPattern(origin)] });
}

/** Must run inside a user gesture. Resolves true when access is (already) granted. */
export function requestOriginAccess(origin) {
	return permissions().request({ origins: [originPattern(origin)] });
}

/** Revoke an optional grant. Required origins cannot be revoked and are skipped. */
export async function revokeOriginAccess(origin) {
	if (isBuiltInOrigin(origin)) return false;
	return permissions().remove({ origins: [originPattern(origin)] });
}
