import { beforeEach, describe, expect, it, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";
import {
	CredentialStoreUnavailableError,
	CredentialStoreUnsupportedError,
	listStoredInstances,
	readInstanceSecret,
	recordCredentialVerification
} from "./credentialStoreClient.js";

const ORIGIN = "https://dev12345.service-now.com";
const PORT = 8123;

function response(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : "Error",
		json: async () => body
	};
}

function secretResponse(overrides: Record<string, unknown> = {}) {
	return response({
		success: true,
		schemaVersion: 3,
		instanceUrl: ORIGIN,
		generationId: "generation-1",
		token: "token-1",
		cookie: "JSESSIONID=1",
		lastVerification: null,
		...overrides
	});
}

describe("credentialStoreClient", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", withCompanionProtocol(fetchMock));
	});

	it("validates a named secret read and keeps generation identity internal to the entry", async () => {
		fetchMock.mockResolvedValueOnce(secretResponse());

		const result = await readInstanceSecret(`${ORIGIN}/nav_to.do?uri=x`, { port: PORT });

		expect(result).toMatchObject({
			instanceUrl: ORIGIN,
			state: "present",
			entry: { generationId: "generation-1", token: "token-1", cookie: "JSESSIONID=1" }
		});
		expect(fetchMock).toHaveBeenCalledWith(
			`http://127.0.0.1:${PORT}/mcp/credentials/instance?instanceUrl=${encodeURIComponent(ORIGIN)}`,
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Authorization: expect.stringMatching(/^SNMCP-HMAC id=mcp, ts=\d+, nonce=[\w-]{22}, sig=[\w-]{43}$/)
				})
			})
		);
	});

	it("keeps a missing origin distinguishable from a rejected tombstone", async () => {
		fetchMock
			.mockResolvedValueOnce(
				response(
					{ success: false, error: { code: "not_found", message: "No credentials" } },
					404
				)
			)
			.mockResolvedValueOnce(
				secretResponse({
					generationId: "generation-rejected",
					token: null,
					cookie: null,
					lastVerification: {
						result: "rejected",
						observedAt: "2026-09-25T12:00:00.000Z",
						statusCode: 401
					}
				})
			);

		await expect(readInstanceSecret(ORIGIN, { port: PORT })).resolves.toMatchObject({
			state: "missing",
			entry: null
		});
		await expect(readInstanceSecret(ORIGIN, { port: PORT })).resolves.toMatchObject({
			state: "tombstone",
			entry: { generationId: "generation-rejected", token: null, cookie: null }
		});
	});

	it("reports accepted evidence using the exact origin and generation", async () => {
		fetchMock.mockResolvedValueOnce(
			response({
				success: true,
				schemaVersion: 3,
				instanceUrl: ORIGIN,
				generationId: "generation-1",
				lastVerification: {
					result: "accepted",
					observedAt: "2026-09-25T12:01:00.000Z",
					statusCode: 204
				}
			})
		);

		const result = await recordCredentialVerification(ORIGIN, "generation-1", 204, {
			port: PORT
		});

		expect(result.kind).toBe("recorded");
		expect(fetchMock).toHaveBeenCalledWith(
			`http://127.0.0.1:${PORT}/mcp/credentials/instance/verification`,
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					instanceUrl: ORIGIN,
					generationId: "generation-1",
					statusCode: 204
				})
			})
		);
	});

	it("treats a stale generation verification as an explicit no-op", async () => {
		fetchMock.mockResolvedValueOnce(
			response(
				{
					success: false,
					error: { code: "stale_generation", message: "Generation is no longer current." }
				},
				409
			)
		);

		await expect(
			recordCredentialVerification(ORIGIN, "generation-old", 200, { port: PORT })
		).resolves.toEqual({ kind: "stale_generation" });
	});

	it("rejects secret fields in bulk metadata", async () => {
		fetchMock.mockResolvedValueOnce(
			response({
				success: true,
				schemaVersion: 3,
				serverTime: "2026-09-25T12:00:00.000Z",
				instances: [
					{
						instanceUrl: ORIGIN,
						credentialPresent: true,
						lastVerification: null,
						generationId: "must-not-be-public"
					}
				]
			})
		);

		await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
			/unexpected field "generationId"/i
		);
	});

	it("distinguishes unavailable and unsupported local stores", async () => {
		fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
		await expect(listStoredInstances({ port: PORT })).rejects.toBeInstanceOf(
			CredentialStoreUnavailableError
		);

		fetchMock.mockResolvedValueOnce(
			response(
				{
					success: false,
					error: { code: "unsupported_schema", message: "Upgrade", storeSchemaVersion: 4 }
				},
				503
			)
		);
		await expect(listStoredInstances({ port: PORT })).rejects.toBeInstanceOf(
			CredentialStoreUnsupportedError
		);
	});

	it("refuses a secret read that arrives unsealed, even with a valid proof", async () => {
		vi.stubGlobal("fetch", withCompanionProtocol(fetchMock, { sealSecrets: false }));
		fetchMock.mockResolvedValueOnce(secretResponse());
		await expect(readInstanceSecret(ORIGIN, { port: PORT })).rejects.toMatchObject({ code: "malformed_response" });
	});

	it("treats an answer that does not prove the MCP token as companion_untrusted", async () => {
		vi.stubGlobal("fetch", withCompanionProtocol(fetchMock, { token: "snmcp_mcp_some-other-token-0123456789abcdefghijkl" }));
		fetchMock.mockResolvedValue(secretResponse());
		// The fake companion knows a different token: our signature fails there (401, never proven).
		await expect(readInstanceSecret(ORIGIN, { port: PORT })).rejects.toMatchObject({ code: "unauthorized" });
		expect(fetchMock).not.toHaveBeenCalled();

		// A plain responder that ignores the protocol: 200 without a proof.
		vi.stubGlobal("fetch", fetchMock);
		await expect(readInstanceSecret(ORIGIN, { port: PORT })).rejects.toMatchObject({ code: "companion_untrusted" });
		await expect(listStoredInstances({ port: PORT })).rejects.toMatchObject({ code: "companion_untrusted" });
	});
});
