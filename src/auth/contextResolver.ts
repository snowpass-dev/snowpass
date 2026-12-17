/**
 * Resolves a per-call request context (base URL + auth headers).
 *
 * - When `instanceUrl` is provided, credentials come from the origin-keyed
 *   store via `resolveInstanceContext` (browser-SSO capture).
 * - When `instanceUrl` is omitted and the startup auth type is `browser`
 *   (the default), the configured `SNOWPASS_BASE_URL` goes through the same
 *   origin-keyed path — so a zero-credential install works end to end.
 * - When `instanceUrl` is omitted and the startup auth type is basic, token
 *   or oauth, the `AuthService` singleton supplies the headers (existing
 *   behavior for users who explicitly configured credentials).
 */
import { SNOWPASS_CONFIG } from "../config/index.js";
import { AuthService } from "./AuthService.js";
import {
	InstanceContext,
	missingInstanceGuidance,
	resolveInstanceContext
} from "./instanceCredentials.js";

export async function resolveContext(instanceUrl?: string): Promise<InstanceContext> {
	if (instanceUrl) {
		return resolveInstanceContext(instanceUrl);
	}
	if (SNOWPASS_CONFIG.auth.type === "browser") {
		if (!SNOWPASS_CONFIG.baseUrl) {
			throw new Error(missingInstanceGuidance());
		}
		return resolveInstanceContext(SNOWPASS_CONFIG.baseUrl);
	}
	const authHeaders = await AuthService.getInstance().getAuthHeaders();
	return {
		baseUrl: SNOWPASS_CONFIG.baseUrl,
		authHeaders
	};
}
