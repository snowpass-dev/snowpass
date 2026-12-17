/**
 * Contract conformance for the schema-v3 credential store.
 *
 * Every assertion here is driven by the contract at
 * `src/auth/contracts/credential-store-v3.json`. The point is not to re-test
 * the client — the client suites already do that — but to prove the client
 * implements the *same* wire contract the file describes: the same schema
 * version, the same origin normalization, the same secret-read and generation
 * fields, the same verification updates, the same stale no-op, and the same
 * structured errors.
 *
 * The client's own validation is exercised through observable behavior only:
 * responses are the contract's own examples, and forbidden fields are the
 * contract's own forbidden lists.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	CREDENTIAL_STORE_SCHEMA_VERSION,
	CredentialStoreMissingError,
	CredentialStoreResponseError,
	CredentialStoreUnavailableError,
	CredentialStoreUnsupportedError,
	listStoredInstances,
	normalizeOrigin,
	readInstanceSecret,
	recordCredentialVerification
} from "@auth/credentialStoreClient.js";

import {
	bulkExample,
	createFetchRecorder,
	credentialWriteExample,
	fixture,
	legacyRouteMissingResponse,
	readContractBytes,
	secretReadExample,
	structuredErrorFor,
	verificationExample,
	type FetchRecorder
} from "../../tests/helpers/credentialStoreFixture.js";

const PORT = 8123;
const BULK_URL = `http://127.0.0.1:${PORT}/mcp/credentials/instances`;
const SECRET_URL = `http://127.0.0.1:${PORT}/mcp/credentials/instance?instanceUrl=${encodeURIComponent(
	"https://example.service-now.com"
)}`;
const VERIFICATION_URL = `http://127.0.0.1:${PORT}/mcp/credentials/instance/verification`;

describe("schema-v3 credential-store contract", () => {
	let recorder: FetchRecorder;

	beforeEach(() => {
		recorder = createFetchRecorder();
		vi.stubGlobal("fetch", recorder.fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	// ── The fixture itself ───────────────────────────────────────────────────

	describe("frozen fixture", () => {
		it("is a readable, non-empty contract file", () => {
			expect(readContractBytes().length).toBeGreaterThan(0);
		});

		it("declares the schema version the client implements", () => {
			expect(fixture.schemaVersion).toBe(CREDENTIAL_STORE_SCHEMA_VERSION);
			expect(CREDENTIAL_STORE_SCHEMA_VERSION).toBe(3);
		});

		it("names this server as a consumer of the companion-owned contract", () => {
			expect(fixture.owner).toMatch(/companion/i);
			expect(fixture.consumers.join(" ")).toMatch(/servicenow-mcp/);
		});

		it("freezes the field sets for every operation the client performs", () => {
			const { bulkStatus, secretRead, verification, staleUpdate } = fixture.operations;

			expect(bulkStatus.path).toBe("/mcp/credentials/instances");
			expect(secretRead.path).toContain("/mcp/credentials/instance");
			expect(verification.path).toBe("/mcp/credentials/instance/verification");
			expect(staleUpdate.appliesTo).toContain(
				`${verification.method} ${verification.path}`
			);
			// Pairings live in the encrypted store document (no plaintext state file).
			expect(fixture.storeDocument.optionalTopLevelFields).toEqual(["pairings"]);
		});
	});

	// ── Origin normalization ─────────────────────────────────────────────────

	describe("origin normalization", () => {
		it("reduces any URL form to the bare origin the contract keys entries by", () => {
			const forms = [
				"https://example.service-now.com",
				"https://example.service-now.com/",
				"https://example.service-now.com/nav_to.do?uri=/sys.scripts/list.do",
				"https://example.service-now.com/#/now/nav/ui"
			];
			for (const form of forms) {
				expect(normalizeOrigin(form)).toBe("https://example.service-now.com");
			}
		});

		it("rejects a value that is not a URL at all", () => {
			expect(() => normalizeOrigin("example.service-now.com")).toThrow(/Invalid instanceUrl/);
		});

		it("sends the normalized origin, not the caller's URL, on every request", async () => {
			recorder.enqueue({ status: 200, body: secretReadExample() });
			await readInstanceSecret("https://example.service-now.com/api/now/table/incident", {
				port: PORT
			});

			recorder.enqueue({ status: 200, body: verificationExample() });
			await recordCredentialVerification(
				"https://example.service-now.com/api/now/table/incident",
				"gen-example-0001",
				200,
				{ port: PORT }
			);

			expect(recorder.urls()).toEqual([SECRET_URL, VERIFICATION_URL]);
		});

		it("rejects a bulk item whose instanceUrl is not already an origin", async () => {
			const body = bulkExample();
			body.instances = [
				{
					instanceUrl: "https://example.service-now.com/nav_to.do",
					credentialPresent: true,
					lastVerification: null
				}
			];
			recorder.enqueue({ status: 200, body });

			await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
				/instanceUrl must be an origin URL/
			);
		});
	});

	// ── Bulk status (list_instances) ─────────────────────────────────────────

	describe("bulk status", () => {
		it("accepts the frozen 200 example verbatim", async () => {
			recorder.enqueue({ status: 200, body: bulkExample() });

			await expect(listStoredInstances({ port: PORT })).resolves.toEqual([
				{
					instanceUrl: "https://example.service-now.com",
					credentialPresent: true,
					lastVerification: {
						result: "accepted",
						observedAt: "2026-09-24T08:15:00.000Z",
						statusCode: 200
					},
					lastCapturedAt: "2026-09-24T08:10:00.000Z",
					userName: "example.user"
				}
			]);
		});

		it("reads an absent lastCapturedAt or userName as null", async () => {
			const body = bulkExample();
			const item = (body.instances as Record<string, unknown>[])[0];
			delete item.lastCapturedAt;
			delete item.userName;
			recorder.enqueue({ status: 200, body });

			const [parsed] = await listStoredInstances({ port: PORT });
			expect(parsed.lastCapturedAt).toBeNull();
			expect(parsed.userName).toBeNull();
		});

		it("rejects a bulk item whose userName is not a string or null", async () => {
			const body = bulkExample();
			(body.instances as Record<string, unknown>[])[0].userName = 42;
			recorder.enqueue({ status: 200, body });

			await expect(listStoredInstances({ port: PORT })).rejects.toThrow(/userName must be a string or null/);
		});

		it("rejects a bulk item carrying a malformed lastCapturedAt", async () => {
			const body = bulkExample();
			const item = (body.instances as Record<string, unknown>[])[0];
			item.lastCapturedAt = "yesterday";
			recorder.enqueue({ status: 200, body });

			await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
				/lastCapturedAt must be null or a canonical ISO 8601 timestamp/
			);
		});

		it("parses a bulk item carrying a valid ISO lastCapturedAt unchanged", async () => {
			const body = bulkExample();
			const item = (body.instances as Record<string, unknown>[])[0];
			item.lastCapturedAt = "2026-09-24T08:00:00.000Z";
			recorder.enqueue({ status: 200, body });

			await expect(listStoredInstances({ port: PORT })).resolves.toEqual([
				{
					instanceUrl: "https://example.service-now.com",
					credentialPresent: true,
					lastVerification: {
						result: "accepted",
						observedAt: "2026-09-24T08:15:00.000Z",
						statusCode: 200
					},
					lastCapturedAt: "2026-09-24T08:00:00.000Z",
					userName: "example.user"
				}
			]);
		});

		it("makes exactly one request to the frozen bulk route", async () => {
			recorder.enqueue({ status: 200, body: bulkExample() });
			await listStoredInstances({ port: PORT });

			expect(recorder.requests).toHaveLength(1);
			expect(recorder.urls()).toEqual([BULK_URL]);
		});

		it("rejects every field the fixture forbids in the bulk envelope", async () => {
			const forbidden = fixture.operations.bulkStatus.responses!["200"]
				.forbiddenFields as string[];

			for (const field of forbidden) {
				recorder.reset();
				const body = bulkExample();
				const item = (body.instances as Record<string, unknown>[])[0];
				item[field] = "must-not-be-public";
				recorder.enqueue({ status: 200, body });

				await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
					new RegExp(`unexpected field "${field}"`, "i")
				);
			}
		});

		it("rejects every field the fixture omits from the bulk item", async () => {
			// lastCapturedAt and userName are always sent but read as null when absent.
			const expected = (fixture.operations.bulkStatus.responses!["200"].itemFields as string[]).filter(
				(field) => field !== "lastCapturedAt" && field !== "userName"
			);
			expect(expected).toEqual(["instanceUrl", "credentialPresent", "lastVerification"]);

			for (const field of expected) {
				recorder.reset();
				const body = bulkExample();
				delete (body.instances as Record<string, unknown>[])[0][field];
				recorder.enqueue({ status: 200, body });

				await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
					new RegExp(`missing field "${field}"`, "i")
				);
			}
		});

		it("accepts an empty origin list, so an unauthenticated store stays empty", async () => {
			const body = bulkExample();
			body.instances = [];
			recorder.enqueue({ status: 200, body });

			await expect(listStoredInstances({ port: PORT })).resolves.toEqual([]);
		});

		it("never exposes a secret or a generation ID, whatever the store holds", async () => {
			const body = bulkExample();
			body.instances = [
				{
					instanceUrl: "https://accepted.service-now.com",
					credentialPresent: true,
					lastVerification: {
						result: "accepted",
						observedAt: "2026-09-24T08:15:00.000Z",
						statusCode: 200
					}
				},
				{
					instanceUrl: "https://rejected.service-now.com",
					credentialPresent: false,
					lastVerification: {
						result: "rejected",
						observedAt: "2026-09-24T09:15:00.000Z",
						statusCode: 401
					}
				}
			];
			recorder.enqueue({ status: 200, body });

			const stored = await listStoredInstances({ port: PORT });

			const expectedItemFields = [
				...(fixture.operations.bulkStatus.responses!["200"].itemFields as string[]),
				...(fixture.operations.bulkStatus.responses!["200"].optionalItemFields as string[])
			].sort();
			expect(stored).toHaveLength(2);
			for (const item of stored) {
				expect(Object.keys(item).sort()).toEqual(expectedItemFields);
			}
			expect(JSON.stringify(stored)).not.toMatch(/token|cookie|generationId/i);
		});

		it("requires every frozen envelope field", async () => {
			for (const field of fixture.operations.bulkStatus.responses!["200"].fields as string[]) {
				if (field === "schemaVersion") continue; // version is checked first, as unsupported
				recorder.reset();
				const body = bulkExample();
				delete body[field];
				recorder.enqueue({ status: 200, body });

				await expect(listStoredInstances({ port: PORT }), field).rejects.toThrow(
					new RegExp(`missing field "${field}"`, "i")
				);
			}
		});
	});

	// ── Secret read ──────────────────────────────────────────────────────────

	describe("secret read", () => {
		it("accepts the frozen 200 example and keeps the generation internal", async () => {
			recorder.enqueue({ status: 200, body: secretReadExample() });

			const result = await readInstanceSecret("https://example.service-now.com", {
				port: PORT
			});

			expect(result.state).toBe("present");
			expect(result.entry).toMatchObject({
				schemaVersion: 3,
				instanceUrl: "https://example.service-now.com",
				generationId: "gen-example-0001",
				token: "example-token-value",
				cookie: "example-cookie-value",
				lastVerification: null
			});
		});

		it("reports the frozen 404 as a missing origin, not as an error", async () => {
			recorder.enqueue(structuredErrorFor("not_found"));

			await expect(
				readInstanceSecret("https://example.service-now.com", { port: PORT })
			).resolves.toEqual({
				instanceUrl: "https://example.service-now.com",
				state: "missing",
				entry: null
			});
		});

		it("rejects a secret read whose origin is not the one requested", async () => {
			const body = secretReadExample();
			body.instanceUrl = "https://other.service-now.com";
			recorder.enqueue({ status: 200, body });

			await expect(
				readInstanceSecret("https://example.service-now.com", { port: PORT })
			).rejects.toThrow(/isolation violation/i);
		});

		it("rejects a tombstone that still carries secret material", async () => {
			const body = secretReadExample();
			body.lastVerification = {
				result: "rejected",
				observedAt: "2026-09-25T00:00:00.000Z",
				statusCode: 401
			};
			recorder.enqueue({ status: 200, body });

			await expect(
				readInstanceSecret("https://example.service-now.com", { port: PORT })
			).rejects.toThrow(/rejected evidence cannot include secret material/);
		});
	});

	// ── Generation write ─────────────────────────────────────────────────────

	describe("credential write", () => {
		it("is a companion-only operation: this server never writes credentials", async () => {
			// The companion mints generation IDs. The MCP only ever reads, so
			// there is deliberately no write client to drift from the fixture.
			const write = fixture.operations.credentialWrite;
			expect(write.method).toBe("POST");
			expect(write.path).toBe("/mcp/credentials/instance");
			expect(write.request?.forbiddenRequestFields).toEqual(["refreshTime", "generationId"]);

			// The frozen write response keys the same origin the request named and
			// returns only what a consumer needs to correlate the new generation.
			const written = credentialWriteExample();
			expect(Object.keys(written).sort()).toEqual(
				[...(write.responses!["200"].fields as string[])].sort()
			);
			expect(normalizeOrigin(written.instanceUrl as string)).toBe(written.instanceUrl);

			recorder.enqueue({ status: 200, body: secretReadExample() });
			await readInstanceSecret("https://example.service-now.com", { port: PORT });
			recorder.enqueue({ status: 200, body: verificationExample() });
			await recordCredentialVerification(
				"https://example.service-now.com",
				"gen-example-0001",
				200,
				{ port: PORT }
			);

			// The write route is never called: writes belong to the browser
			// extension's captures alone.
			for (const request of recorder.requests) {
				expect(request.url).not.toBe(`http://127.0.0.1:${PORT}/mcp/credentials/instance`);
				expect(request.url).not.toBe(`http://127.0.0.1:${PORT}/mcp/credentials`);
				expect(request.method).not.toBe("DELETE");
			}
			expect(
				recorder.requests.filter((request) => request.method === "POST")
			).toHaveLength(1);
		});
	});

	// ── Verification update ──────────────────────────────────────────────────

	describe("verification update", () => {
		it("sends exactly the frozen request fields", async () => {
			const request = fixture.operations.verification.request!;
			recorder.enqueue({ status: 200, body: verificationExample() });

			await recordCredentialVerification(
				"https://example.service-now.com",
				"gen-example-0001",
				200,
				{ port: PORT }
			);

			const sent = recorder.requests[0];
			expect(sent.method).toBe("POST");
			expect(sent.url).toBe(VERIFICATION_URL);
			expect(Object.keys(sent.body as object).sort()).toEqual(
				[...request.fields!].sort()
			);
			expect(sent.body).toEqual(request.example);
		});

		it("accepts the frozen 200 example for the generation it reported", async () => {
			recorder.enqueue({ status: 200, body: verificationExample() });

			await expect(
				recordCredentialVerification(
					"https://example.service-now.com",
					"gen-example-0001",
					200,
					{ port: PORT }
				)
			).resolves.toEqual({
				kind: "recorded",
				update: {
					schemaVersion: 3,
					instanceUrl: "https://example.service-now.com",
					generationId: "gen-example-0001",
					lastVerification: {
						result: "accepted",
						observedAt: "2026-09-25T00:00:00.000Z",
						statusCode: 200
					}
				}
			});
		});

		it("never reports a status the contract does not allow as evidence", async () => {
			// The contract derives accepted/rejected from the status itself
			// (2xx or 401 only), so the client refuses to send anything else
			// rather than having the server guess.
			for (const statusCode of [199, 300, 403, 404, 500]) {
				await expect(
					recordCredentialVerification(
						"https://example.service-now.com",
						"gen-example-0001",
						statusCode,
						{ port: PORT }
					)
				).rejects.toBeInstanceOf(CredentialStoreResponseError);
			}
			expect(recorder.requests).toHaveLength(0);
		});

		it("rejects evidence recorded against a different generation", async () => {
			const body = verificationExample();
			body.generationId = "gen-someone-else";
			recorder.enqueue({ status: 200, body });

			await expect(
				recordCredentialVerification(
					"https://example.service-now.com",
					"gen-example-0001",
					200,
					{ port: PORT }
				)
			).rejects.toThrow(/did not identify the requested origin and generation/);
		});

		it("rejects evidence whose status contradicts the status that was reported", async () => {
			const body = verificationExample();
			(body.lastVerification as Record<string, unknown>).statusCode = 204;
			recorder.enqueue({ status: 200, body });

			await expect(
				recordCredentialVerification(
					"https://example.service-now.com",
					"gen-example-0001",
					200,
					{ port: PORT }
				)
			).rejects.toThrow(/did not match the reported status/);
		});

		it("reports the frozen not_found for an origin the store never held", async () => {
			recorder.enqueue(structuredErrorFor("not_found"));

			await expect(
				recordCredentialVerification(
					"https://example.service-now.com",
					"gen-example-0001",
					200,
					{ port: PORT }
				)
			).rejects.toBeInstanceOf(CredentialStoreMissingError);
		});
	});

	// ── Stale no-op ──────────────────────────────────────────────────────────

	describe("stale generation no-op", () => {
		it("treats the frozen 409 as an explicit no-op, not a failure", async () => {
			const spec = fixture.operations.staleUpdate.responses!["409"];
			const { method, path } = fixture.operations.verification;
			expect(fixture.operations.staleUpdate.appliesTo).toContain(`${method} ${path}`);

			const body = structuredClone(spec.example!);
			expect(Object.keys(body)).toEqual(fixture.operations.structuredError.fields);
			expect(Object.keys(body.error).sort()).toEqual([...spec.errorFields!].sort());
			recorder.enqueue({ status: 409, body });

			await expect(
				recordCredentialVerification(
					"https://example.service-now.com",
					"gen-example-0001",
					200,
					{ port: PORT }
				)
			).resolves.toEqual({ kind: "stale_generation" });
			// A no-op is a success: the caller must not treat a superseded
			// generation as a write failure.
			expect(recorder.requests).toHaveLength(1);
		});
	});

	// ── Structured errors ────────────────────────────────────────────────────

	describe("structured errors", () => {
		it("keeps the fixture's code → status table internally consistent", () => {
			for (const [code, status] of Object.entries(
				fixture.operations.structuredError.errorCodes
			)) {
				expect(status, code).toBeGreaterThanOrEqual(400);
				expect(status, code).toBeLessThan(600);
			}
		});

		it("maps an unsupported store to one actionable upgrade error", async () => {
			recorder.enqueue({
				status: fixture.operations.structuredError.errorCodes.unsupported_schema,
				body: {
					success: false,
					error: {
						code: "unsupported_schema",
						message: "store uses schema version 4",
						storeSchemaVersion: 4
					}
				}
			});

			await expect(listStoredInstances({ port: PORT })).rejects.toThrow(
				/schema version 4 is unsupported.*Upgrade the companion and servicenow-mcp/s
			);
		});

		it("keeps an unavailable store distinct from missing and rejected credentials", async () => {
			recorder.fetchMock.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
			const unavailable = await listStoredInstances({ port: PORT }).catch((error) => error);
			expect(unavailable).toBeInstanceOf(CredentialStoreUnavailableError);
			expect(unavailable).not.toBeInstanceOf(CredentialStoreMissingError);
			expect(unavailable).not.toBeInstanceOf(CredentialStoreUnsupportedError);
		});

		it("surfaces every other frozen store-state failure as a response error", async () => {
			for (const code of ["write_failed", "internal_error"] as const) {
				recorder.reset();
				recorder.enqueue(structuredErrorFor(code));

				const error = await listStoredInstances({ port: PORT }).catch((thrown) => thrown);
				expect(error, code).toBeInstanceOf(CredentialStoreResponseError);
				expect((error as CredentialStoreResponseError).code, code).toBe(code);
			}
		});

		it("never echoes credential material in a structured error", async () => {
			for (const code of Object.keys(
				fixture.operations.structuredError.errorCodes
			) as (keyof typeof fixture.operations.structuredError.errorCodes)[]) {
				recorder.reset();
				recorder.enqueue(structuredErrorFor(code));

				const error = await listStoredInstances({ port: PORT }).catch((thrown) => thrown);
				const serialized = `${(error as Error).message} ${JSON.stringify(error, Object.getOwnPropertyNames(error))}`;
				expect(serialized, code).not.toMatch(/example-token-value|example-cookie-value/);
			}
		});
	});
});
