/**
 * ServiceNow error body reader
 */

/**
 * Turn a failed ServiceNow response into a message a caller can act on.
 *
 * The platform explains refusals in the body (`error.message` plus a
 * `error.detail` naming the offending fields or policy), so the status code
 * alone leaves a caller guessing. This prefers those fields and falls back to
 * the raw body, then to a plain note when the body is not JSON at all.
 */
export async function describeServiceNowError(response: {
	statusCode: number;
	body: { json(): Promise<unknown> };
}): Promise<string> {
	const prefix = `ServiceNow API error: ${response.statusCode}`;
	try {
		const body = (await response.body.json()) as {
			error?: { message?: string; detail?: string };
		};
		const message = body?.error?.message?.trim();
		const detail = body?.error?.detail?.trim();
		if (message || detail)
			return `${prefix} - ${[message, detail].filter(Boolean).join(" - ")}`;
		return `${prefix} - ${JSON.stringify(body)}`;
	} catch {
		return `${prefix} (response body was not JSON)`;
	}
}
