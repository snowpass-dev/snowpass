/**
 * Make a fake companion `fetch` speak the authentication protocol.
 *
 * `withCompanionProtocol(inner)` wraps a fetch stub that answers companion
 * routes with plain JSON (as the suites did before the HMAC protocol). For
 * every request the MCP signed (`Authorization: SNMCP-HMAC …`) it:
 *   - checks the signature against the MCP token (a bad one becomes a 401),
 *   - seals `token`/`cookie` of a 200 secret read into `sealed`,
 *   - adds `X-Snmcp-Proof` to every non-401 response,
 * exactly as the real companion does. Requests without that header pass
 * through untouched. The inner stub still sees (and records) the original
 * call, so assertions on it keep working.
 */
import {
	deriveAuthKey,
	deriveSealKey,
	parseAuthorization,
	responseProof,
	sealSecrets,
	verifyRequestSignature
} from "../../src/companion/protocol.js";
import { TEST_MCP_TOKEN } from "./companionEnv.js";

type FetchLike = (input: any, init?: any) => Promise<any>;

function headerValue(headers: unknown, name: string): string | undefined {
	if (!headers) return undefined;
	if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
	for (const [key, value] of Object.entries(headers as Record<string, string>)) {
		if (key.toLowerCase() === name.toLowerCase()) return value;
	}
	return undefined;
}

async function bodyText(response: any): Promise<string> {
	if (response === undefined || response === null) return "";
	if (typeof response.text === "function" && typeof response.arrayBuffer === "function") {
		return await response.text();
	}
	if (typeof response.json === "function") {
		try {
			const value = await response.json();
			return value === undefined ? "" : JSON.stringify(value);
		} catch {
			return "";
		}
	}
	return "";
}

export interface CompanionProtocolOptions {
	/** The MCP token the fake companion knows (default: the suite-wide TEST_MCP_TOKEN). */
	token?: string;
	/** Leave secret reads unsealed (to test the client's rejection of plaintext secrets). */
	sealSecrets?: boolean;
}

export function withCompanionProtocol<T extends FetchLike>(inner: T, options: CompanionProtocolOptions = {}): T {
	const wrapped = async (input: any, init?: any) => {
		const authorization = headerValue(init?.headers, "authorization");
		const parts = parseAuthorization(authorization);
		if (!parts) return inner(input, init);
		const authKey = deriveAuthKey(options.token ?? process.env.SNC_COMPANION_TOKEN ?? TEST_MCP_TOKEN);
		const url = new URL(String(input));
		const method = (init?.method ?? "GET").toUpperCase();
		const requestBody = typeof init?.body === "string" ? init.body : "";
		const signed = verifyRequestSignature(
			authKey,
			{ method, target: url.pathname + url.search, ts: parts.ts, nonce: parts.nonce, body: requestBody },
			parts.sig
		);
		if (!signed) {
			return new Response(JSON.stringify({ success: false, error: { code: "unauthorized", message: "fake" } }), {
				status: 401,
				headers: { "content-type": "application/json" }
			});
		}
		const response = await inner(input, init);
		const status: number = response?.status ?? 200;
		let text = await bodyText(response);
		if (
			options.sealSecrets !== false &&
			method === "GET" &&
			url.pathname === "/mcp/credentials/instance" &&
			status === 200
		) {
			try {
				const parsed = JSON.parse(text);
				if (parsed && typeof parsed === "object" && ("token" in parsed || "cookie" in parsed)) {
					const sealed = sealSecrets(deriveSealKey(authKey), parts.nonce, {
						token: parsed.token ?? null,
						cookie: parsed.cookie ?? null
					});
					// Same field order as the companion: `sealed` where `token` was.
					const ordered: Record<string, unknown> = {};
					for (const [key, value] of Object.entries(parsed)) {
						if (key === "token" || (key === "cookie" && !("token" in parsed))) ordered.sealed = sealed;
						else if (key !== "cookie") ordered[key] = value;
					}
					text = JSON.stringify(ordered);
				}
			} catch {
				// Not JSON: leave it as the stub wrote it.
			}
		}
		const headers: Record<string, string> = { "content-type": "application/json" };
		if (status !== 401) headers["x-snmcp-proof"] = responseProof(authKey, parts.nonce, status, text);
		return new Response(text === "" ? null : text, {
			status,
			statusText: response?.statusText ?? "",
			headers
		});
	};
	return wrapped as unknown as T;
}
