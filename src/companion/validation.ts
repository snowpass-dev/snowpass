/**
 * Request-field validation for the credential routes. Every failure is a
 * StoreError with the frozen contract code; messages never echo secrets.
 */
import { StoreError } from "./store.js";

export const MAX_INSTANCE_URL_LENGTH = 256;
export const MAX_USER_NAME_LENGTH = 256;
export const MAX_LABEL_LENGTH = 64;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Canonical origin of an instance URL: https, or http only for localhost
 * (development instances). Origin only — no path, query, hash or userinfo.
 */
export function parseInstanceUrl(
	value: unknown,
	requiredMessage = "instanceUrl is required"
): string {
	if (typeof value !== "string" || !value) {
		throw new StoreError("instance_url_required", requiredMessage, 400);
	}
	if (value.length > MAX_INSTANCE_URL_LENGTH) {
		throw new StoreError("instance_url_invalid", "instanceUrl too long", 400);
	}
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		throw new StoreError("instance_url_invalid", "invalid instanceUrl", 400);
	}
	const localHttp = parsed.protocol === "http:" && LOCAL_HOSTS.has(parsed.hostname);
	if (parsed.protocol !== "https:" && !localHttp) {
		throw new StoreError(
			"instance_url_invalid",
			"instanceUrl must use https (http is allowed only for localhost)",
			400
		);
	}
	if (parsed.username || parsed.password) {
		throw new StoreError(
			"instance_url_invalid",
			"instanceUrl must not contain credentials",
			400
		);
	}
	if ((parsed.pathname !== "/" && parsed.pathname !== "") || parsed.search || parsed.hash) {
		throw new StoreError(
			"instance_url_invalid",
			"instanceUrl must be origin only (no path/query/hash)",
			400
		);
	}
	return parsed.origin;
}

function parseSecret(value: unknown, field: string): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string") {
		throw new StoreError("credentials_invalid", `${field} must be a string`, 400);
	}
	return value;
}

/** token and/or cookie; at least one present. */
export function parseSecrets(body: Record<string, unknown>): {
	token: string | null;
	cookie: string | null;
} {
	const token = parseSecret(body.token, "token");
	const cookie = parseSecret(body.cookie, "cookie");
	if (!token && !cookie) {
		throw new StoreError("credentials_required", "token or cookie required", 400);
	}
	return { token, cookie };
}

export function parseUserName(value: unknown): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string" || value.length > MAX_USER_NAME_LENGTH) {
		throw new StoreError(
			"credentials_invalid",
			"userName must be a string of at most 256 characters",
			400
		);
	}
	return value;
}

export function parseVerificationBody(body: Record<string, unknown>): {
	generationId: string;
	statusCode: number;
} {
	if (typeof body.generationId !== "string" || !body.generationId) {
		throw new StoreError("verification_invalid", "generationId is required", 400);
	}
	if (!Number.isInteger(body.statusCode)) {
		throw new StoreError("verification_status_invalid", "statusCode must be an integer", 400);
	}
	return { generationId: body.generationId, statusCode: body.statusCode as number };
}

export function parseLabel(value: unknown): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string")
		throw new StoreError("label_invalid", "label must be a string", 400);
	// Printable, trimmed, bounded: labels are shown in the CLI and popup.
	const clean = value
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.trim()
		.slice(0, MAX_LABEL_LENGTH);
	return clean || null;
}
