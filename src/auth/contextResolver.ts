/**
 * Resolves a per-call request context (base URL + auth headers).
 *
 * - When `instanceUrl` is provided, looks up credentials in the companion's
 *   credential store via `resolveInstanceContext`.
 * - When `instanceUrl` is omitted, falls back to the startup-configured
 *   `SNC_BASE_URL` + `AuthService` singleton. SNC_BASE_URL without credentials
 *   is a browser-session default: it resolves through the companion exactly
 *   like a call that named it. Without SNC_BASE_URL there is no default
 *   instance and the call fails with NoDefaultInstanceError, which tells the
 *   user to pass instanceUrl or configure one.
 */
import { SNC_CONFIG } from "../config/index.js";
import { browserSessionDefaultInstance } from "../config/env.js";
import { NoDefaultInstanceError } from "./noDefaultInstance.js";

export { NoDefaultInstanceError } from "./noDefaultInstance.js";
import { AuthService } from "./AuthService.js";
import { InstanceContext, resolveInstanceContext } from "./instanceCredentials.js";

export async function resolveContext(instanceUrl?: string): Promise<InstanceContext> {
	if (instanceUrl) {
		return resolveInstanceContext(instanceUrl);
	}
	const baseUrl = SNC_CONFIG.baseUrl;
	if (!baseUrl) throw new NoDefaultInstanceError();
	const browserDefault = browserSessionDefaultInstance(SNC_CONFIG);
	if (browserDefault) return resolveInstanceContext(browserDefault);
	const authHeaders = await AuthService.getInstance().getAuthHeaders();
	return {
		baseUrl,
		authHeaders
	};
}
