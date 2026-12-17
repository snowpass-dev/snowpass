/**
 * JSON-expecting request unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";

vi.mock("undici", () => ({
	request: vi.fn()
}));

import { request } from "undici";
import { assertJsonResponse, NonJsonResponseError, requestJson } from "./jsonRequest.js";

const URL_ = "https://dev123456.service-now.com/api/now/table/incident?sysparm_limit=1";
const ORIGIN = "https://dev123456.service-now.com";

const NGINX_302 =
	"<html>\n<head><title>302 Found</title></head>\n<body>\n<center><h1>302 Found</h1></center>\n" +
	"<hr><center>nginx/1.17.9</center>\n</body>\n</html>\n";

function response(statusCode: number, headers: Record<string, string>, text = "", json?: unknown) {
	return {
		statusCode,
		headers,
		body: {
			async *[Symbol.asyncIterator]() {
				if (text) yield Buffer.from(text);
			},
			dump: vi.fn().mockResolvedValue(undefined),
			json: vi.fn().mockResolvedValue(json)
		}
	} as any;
}

async function rejection(promise: Promise<unknown>): Promise<NonJsonResponseError> {
	const error = await promise.then(
		() => {
			throw new Error("expected a rejection");
		},
		(e: unknown) => e
	);
	expect(error).toBeInstanceOf(NonJsonResponseError);
	return error as NonJsonResponseError;
}

describe("assertJsonResponse", () => {
	it("passes a JSON response through untouched", async () => {
		const res = response(200, { "content-type": "application/json;charset=UTF-8" });
		await expect(assertJsonResponse(res, URL_)).resolves.toBe(res);
		expect(res.body.dump).not.toHaveBeenCalled();
	});

	it("passes a JSON 4xx error through so the caller keeps its own error handling", async () => {
		const res = response(404, { "content-type": "application/json" });
		await expect(assertJsonResponse(res, URL_)).resolves.toBe(res);
	});

	it("passes 401 through for the auth-retry wrapper, even when it is HTML", async () => {
		const res = response(401, { "content-type": "text/html" }, "<html>login.do</html>");
		await expect(assertJsonResponse(res, URL_)).resolves.toBe(res);
	});

	it("passes 204 and responses without a Content-Type through", async () => {
		const empty = response(204, {});
		const untyped = response(200, {});
		await expect(assertJsonResponse(empty, URL_)).resolves.toBe(empty);
		await expect(assertJsonResponse(untyped, URL_)).resolves.toBe(untyped);
	});

	it("classifies the hibernated-instance 302 as instance_unavailable", async () => {
		const res = response(
			302,
			{
				"content-type": "text/html",
				location:
					"https://hibernate.example.com/api/snc/iron_dome_hibernate_api/instance_not_available" +
					"?instance_name=dev123456.service-now.com"
			},
			NGINX_302
		);
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.code).toBe("non_json_response");
		expect(error.kind).toBe("instance_unavailable");
		expect(error.statusCode).toBe(302);
		expect(error.instanceUrl).toBe(ORIGIN);
		expect(error.location).toBe(
			"https://hibernate.example.com/api/snc/iron_dome_hibernate_api/instance_not_available"
		);
		expect(error.message).toMatch(/^non_json_response \(instance_unavailable\): /);
		expect(error.message).toContain(ORIGIN);
		expect(error.message).toContain("HTTP 302");
		expect(error.message).toContain("hibernated");
		expect(error.message).not.toContain("Unexpected token");
		// The body is drained so the connection is released.
		expect(res.body.dump).toHaveBeenCalled();
	});

	it("classifies a redirect to a login or SSO page as auth_redirect", async () => {
		for (const location of [
			"/login.do?sysparm_goto_url=api",
			"https://idp.example.com/saml2/sso?SAMLRequest=abc",
			"/oauth_auth.do"
		]) {
			const error = await rejection(
				assertJsonResponse(response(302, { location }, ""), URL_)
			);
			expect(error.kind).toBe("auth_redirect");
			expect(error.message).toContain("reauthenticate_instance");
		}
	});

	it("never reports the redirect target's query string", async () => {
		const error = await rejection(
			assertJsonResponse(
				response(302, { location: "https://idp.example.com/saml2/sso?SAMLRequest=secret-token" }),
				URL_
			)
		);
		expect(error.message).not.toContain("secret-token");
		expect(error.location).toBe("https://idp.example.com/saml2/sso");
	});

	it("classifies any other redirect, or one without a Location, as redirect", async () => {
		const moved = await rejection(
			assertJsonResponse(response(301, { location: "https://other.service-now.com/api" }), URL_)
		);
		expect(moved.kind).toBe("redirect");
		const bare = await rejection(assertJsonResponse(response(307, {}), URL_));
		expect(bare.kind).toBe("redirect");
		expect(bare.location).toBeUndefined();
	});

	it("classifies an HTML login page served with 200 as auth_page", async () => {
		const res = response(
			200,
			{ "content-type": "text/html; charset=UTF-8" },
			'<form action="login.do" method="post"><input name="user_password"></form>'
		);
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.kind).toBe("auth_page");
		expect(error.contentType).toBe("text/html");
		expect(error.message).not.toContain("user_password");
	});

	it("classifies a non-JSON 5xx as gateway_error", async () => {
		const res = response(
			502,
			{ "content-type": "text/html" },
			"<html><title>502 Bad Gateway</title></html>"
		);
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.kind).toBe("gateway_error");
		expect(error.message).toContain("HTTP 502");
	});

	it("classifies any other non-JSON body as unexpected_content_type", async () => {
		const res = response(200, { "content-type": "text/html" }, "<html>Down for maintenance</html>");
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.kind).toBe("unexpected_content_type");
	});

	it("still classifies when the body cannot be read", async () => {
		const res = response(503, { "content-type": "text/plain" });
		res.body[Symbol.asyncIterator] = async function* () {
			throw new Error("socket closed");
		};
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.kind).toBe("gateway_error");
	});
});

describe("assertJsonResponse edge cases", () => {
	it("falls back to redirect for an unparseable Location", async () => {
		const error = await rejection(assertJsonResponse(response(302, { location: "http://[bad" }), URL_));
		expect(error.kind).toBe("redirect");
		expect(error.location).toBe("(unparseable Location header)");
	});

	it("matches only the Location path, not a RelayState quoting another path", async () => {
		const error = await rejection(
			assertJsonResponse(
				response(302, { location: "/login.do?sysparm_url=/instance_not_available" }),
				URL_
			)
		);
		expect(error.kind).toBe("auth_redirect");
	});

	it("does not mistake words containing auth markers for login paths", async () => {
		for (const location of ["/lessons/api", "/author/x"]) {
			const error = await rejection(assertJsonResponse(response(302, { location }), URL_));
			expect(error.kind).toBe("redirect");
		}
	});

	it("only reads the start of a large body before classifying", async () => {
		const res = response(200, { "content-type": "text/html" });
		let yielded = 0;
		res.body[Symbol.asyncIterator] = async function* () {
			for (let i = 0; i < 100; i++) {
				yielded++;
				yield Buffer.alloc(1024, "a");
			}
		};
		const error = await rejection(assertJsonResponse(res, URL_));
		expect(error.kind).toBe("unexpected_content_type");
		expect(yielded).toBe(16);
		expect(res.body.dump).toHaveBeenCalled();
	});
});

describe("requestJson", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("forwards the request and checks the response", async () => {
		const res = response(200, { "content-type": "application/json" });
		(request as Mock).mockResolvedValue(res);
		const options = { method: "GET" as const, headers: { Accept: "application/json" } };
		await expect(requestJson(URL_, options)).resolves.toBe(res);
		expect(request).toHaveBeenCalledWith(URL_, options);
	});

	it("rejects a redirect with NonJsonResponseError", async () => {
		(request as Mock).mockResolvedValue(response(302, { location: "/login.do" }));
		await expect(requestJson(URL_, { method: "GET" })).rejects.toBeInstanceOf(NonJsonResponseError);
	});
});
