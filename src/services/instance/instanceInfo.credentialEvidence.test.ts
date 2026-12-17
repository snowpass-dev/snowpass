import { beforeEach, describe, expect, it, vi } from "vitest";
import { withCompanionProtocol } from "../../../tests/helpers/companionProtocol.js";
import { request } from "undici";
import { listStoredInstances, settleAcceptedEvidence } from "../../auth/instanceCredentials.js";
import { fetchInstanceProperties } from "./instanceInfo.js";

vi.mock("undici", () => ({ request: vi.fn() }));

const ORIGIN = "https://dev12345.service-now.com";
const localFetch = vi.fn();
// Signed like the real companion; capture-intent registrations (made before
// every browser login) are answered here so the sequenced mocks below only
// see credential-store traffic.
vi.stubGlobal(
	"fetch",
	withCompanionProtocol(async (input: unknown, init?: { body?: string }) => {
		if (String(input).includes("/companion/capture-intents")) {
			return new Response(
				JSON.stringify({
					success: true,
					instanceUrl: JSON.parse(String(init?.body)).instanceUrl,
					expiresAt: "2026-09-25T12:10:00.000Z"
				}),
				{ status: 200, headers: { "content-type": "application/json" } }
			);
		}
		return localFetch(input, init);
	})
);

function response(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? "OK" : "Error",
		json: async () => body
	};
}

describe("named-instance action evidence", () => {
	beforeEach(() => {
		localFetch.mockReset();
		vi.mocked(request).mockReset();
	});

	it("records accepted evidence and exposes it through the next list_instances read", async () => {
		let verification: Record<string, unknown> | null = null;
		localFetch.mockImplementation(async (url: string, init?: RequestInit) => {
			if (String(url).includes("/mcp/credentials/instances")) {
				return response({
					success: true,
					schemaVersion: 3,
					serverTime: "2026-09-25T12:02:00.000Z",
					instances: [
						{
							instanceUrl: ORIGIN,
							credentialPresent: true,
							lastVerification: verification
						}
					]
				});
			}
			if (String(url).endsWith("/mcp/credentials/instance/verification")) {
				verification = {
					result: "accepted",
					observedAt: "2026-09-25T12:01:00.000Z",
					statusCode: 200
				};
				return response({
					success: true,
					schemaVersion: 3,
					instanceUrl: ORIGIN,
					generationId: "generation-1",
					lastVerification: verification
				});
			}
			return response({
				success: true,
				schemaVersion: 3,
				instanceUrl: ORIGIN,
				generationId: "generation-1",
				token: "token-1",
				cookie: "JSESSIONID=1",
				lastVerification: null
			});
		});

		vi.mocked(request).mockResolvedValue({
			statusCode: 200,
			headers: { "content-type": "application/json" },
			body: {
				json: vi.fn().mockResolvedValue({
					result: [
						{ name: "instance_name", value: "dev12345" },
						{ name: "instance_id", value: "5a3e9f6493db7a50611eddd548373cae" },
						{ name: "glide.buildtag.last", value: "glide-australia-02-11-2026__patch5w39-09-18-2026" },
						{ name: "glide.builddate.last", value: "09-23-2026_1511" }
					]
				}),
				dump: vi.fn()
			}
		} as any);

		await expect(fetchInstanceProperties(ORIGIN)).resolves.toMatchObject({
			instanceName: "dev12345",
			instanceId: "5a3e9f6493db7a50611eddd548373cae",
			buildTag: "glide-australia-02-11-2026__patch5w39-09-18-2026"
		});
		// Accepted evidence is reported in the background, off the response path.
		await settleAcceptedEvidence();

		const status = await listStoredInstances({ port: 8123 });
		expect(status).toEqual([
			{
				instanceUrl: ORIGIN,
				credentialPresent: true,
				lastVerification: {
					result: "accepted",
					observedAt: "2026-09-25T12:01:00.000Z",
					statusCode: 200
				},
				lastCapturedAt: null,
				userName: null
			}
		]);
		expect(Object.keys(status[0])).not.toContain("generationId");
		expect(JSON.stringify(status)).not.toContain("token-1");
		expect(JSON.stringify(status)).not.toContain("generation-1");
	});
});
