/**
 * Client side of credential-store-v3.json for the companion management
 * operations: each client function parses the contract's own 200 example and
 * sends the declared method and path. (The credential read/list/verify
 * operations are covered by credentialStoreContract.test.ts; the server side
 * by src/companion/contract.test.ts.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { withCompanionProtocol } from "../../tests/helpers/companionProtocol.js";
import contract from "./contracts/credential-store-v3.json" with { type: "json" };
import {
	getCompanionStatus,
	getPairingState,
	rotateCompanionKey,
	resetCompanion,
	shutdownCompanion,
	startPairing,
	unpairExtensions
} from "./companionClient.js";
import { deleteStoredInstance } from "./credentialStoreClient.js";

type Op = { method: string; path: string; responses: Record<string, { example?: unknown }> };
const ops = contract.operations as unknown as Record<string, Op>;
const PORT = 47699;

function serve(name: string, status = 200) {
	const op = ops[name];
	const example = op.responses[String(status)].example;
	const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
		new Response(JSON.stringify(example), { status, headers: { "content-type": "application/json" } })
	);
	vi.stubGlobal("fetch", withCompanionProtocol(fetchMock));
	return {
		example: example as Record<string, unknown>,
		expectCall() {
			const [url, init] = fetchMock.mock.calls[0];
			const parsed = new URL(url);
			expect(`${init?.method ?? "GET"} ${parsed.pathname}`).toBe(`${op.method} ${op.path.replace(/\?.*$/, "")}`);
			expect(parsed.host).toBe(`127.0.0.1:${PORT}`);
			return { url: parsed, init };
		}
	};
}

afterEach(() => vi.unstubAllGlobals());

describe("companion client conforms to credential-store-v3.json", () => {
	it("companionStatus", async () => {
		const s = serve("companionStatus");
		const status = await getCompanionStatus({ port: PORT });
		s.expectCall();
		expect(status).toMatchObject({ keySource: s.example.keySource, instanceCount: s.example.instanceCount });
		expect(status.pairings).toEqual(s.example.pairings);
	});

	it("pairingStart", async () => {
		const s = serve("pairingStart");
		expect(await startPairing("Work Chrome", { port: PORT })).toEqual({ code: s.example.code, expiresAt: s.example.expiresAt });
		expect(JSON.parse(String(s.expectCall().init?.body))).toEqual({ label: "Work Chrome" });
	});

	it("pairingStatus", async () => {
		const s = serve("pairingStatus");
		expect(await getPairingState("47600-K7QF-M2XD-9WTA", { port: PORT })).toBe(s.example.state);
		expect(s.expectCall().url.searchParams.get("code")).toBe("47600-K7QF-M2XD-9WTA");
	});

	it("unpair", async () => {
		const s = serve("unpair");
		expect(await unpairExtensions({ id: "p1" }, { port: PORT })).toBe(s.example.removed);
		expect(s.expectCall().url.searchParams.get("id")).toBe("p1");
	});

	it("shutdown", async () => {
		const s = serve("shutdown", 202);
		await shutdownCompanion({ port: PORT });
		s.expectCall();
	});

	it("rotateKey", async () => {
		const s = serve("rotateKey");
		expect(await rotateCompanionKey({ port: PORT })).toEqual({ keyId: s.example.keyId, keySource: s.example.keySource });
		expect(JSON.parse(String(s.expectCall().init?.body))).toEqual({});
	});

	it("rotateKey with an explicit target", async () => {
		const s = serve("rotateKey");
		await rotateCompanionKey({ port: PORT, to: "file" });
		expect(JSON.parse(String(s.expectCall().init?.body))).toEqual({ to: "file" });
	});

	it("reset", async () => {
		const s = serve("reset");
		expect(await resetCompanion({ port: PORT })).toEqual({ removedPairings: s.example.removedPairings });
		expect(JSON.parse(String(s.expectCall().init?.body))).toEqual({ confirm: true });
	});

	it("credentialDelete", async () => {
		const s = serve("credentialDelete");
		expect(await deleteStoredInstance(String(s.example.instanceUrl), { port: PORT })).toBe(s.example.deleted);
		expect(s.expectCall().url.searchParams.get("instanceUrl")).toBe(s.example.instanceUrl);
	});
});
