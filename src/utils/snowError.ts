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
		const text =
			message || detail
				? `${prefix} - ${[message, detail].filter(Boolean).join(" - ")}`
				: `${prefix} - ${JSON.stringify(body)}`;
		return text + explainServiceNowFailure(response.statusCode, text);
	} catch {
		return `${prefix} (response body was not JSON)`;
	}
}

/**
 * A next step for failures whose fix is not obvious from the platform's
 * wording. Returns "" when there is nothing useful to add.
 */
export function explainServiceNowFailure(statusCode: number, text: string): string {
	if (/transaction cancelled|maximum execution time|execution time exceeded/i.test(text)) {
		return (
			" (The instance cancelled the query for running too long. Narrow it with an indexed filter " +
			"such as sys_created_on>=... or a sys_id/element_id match, request fewer fields, or lower the " +
			"limit. Retrying the same query will fail the same way.)"
		);
	}
	if (statusCode === 429 || /rate limit/i.test(text)) {
		return (
			" (A rate-limit rule on the instance refused the request. Wait before retrying; reads are retried " +
			"automatically, writes are not, so check whether the write happened before repeating it.)"
		);
	}
	return "";
}

/**
 * The `result` of a successful Table API response, or an error when the
 * body is not a result.
 *
 * A transaction cancelled for running too long can arrive as HTTP 200,
 * because the status line was sent before the cancel; the body then carries
 * `error` instead of `result`. Treating that as an empty success would
 * report "no records" for a query that never finished.
 */
export function tableResultOrThrow(data: unknown, statusCode: number): any {
	const body = data as { result?: unknown; error?: { message?: string; detail?: string } } | null;
	if (body && typeof body === "object" && "result" in body && !body.error) return body.result;
	const message = [body?.error?.message, body?.error?.detail]
		.map((part) => (typeof part === "string" ? part.trim() : ""))
		.filter(Boolean)
		.join(" - ");
	const text = `ServiceNow API error: HTTP ${statusCode} with ${message ? `an error body - ${message}` : "no result in the body"}`;
	throw new Error(text + explainServiceNowFailure(statusCode, text));
}
