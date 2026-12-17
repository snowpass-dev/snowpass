/**
 * The v3 contract JSON (src/auth/contracts/credential-store-v3.json) is the
 * single description of the companion API. This suite drives the real
 * companion through every operation and checks the responses against it:
 * exact top-level fields, item fields, forbidden fields, role gates and the
 * error-code table, and that every authenticated response is proven. The
 * client side is checked against the same file in
 * src/auth/credentialStoreContract.test.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import contract from "../auth/contracts/credential-store-v3.json" with { type: "json" };
import { CONTRACT_VERSION, SCHEMA_VERSION } from "./constants.js";
import {
	EXT_ORIGIN,
	cleanupTempHomes,
	completePairing,
	openSealed,
	rawRequest,
	startTestCompanion,
	type RawResponse,
	type TestCompanion
} from "../../tests/helpers/companionHarness.js";

type Operation = {
	method?: string;
	path?: string;
	roles?: string[];
	request?: { fields?: string[]; optionalFields?: string[]; exactFields?: string[] };
	responses: Record<
		string,
		{ fields?: string[]; itemFields?: string[]; forbiddenFields?: string[]; exactFields?: unknown; example?: any; sealedPlaintextExample?: any }
	>;
	errorCodes?: Record<string, number>;
};
const operations = contract.operations as unknown as Record<string, Operation>;
const errorCodes = operations.structuredError.errorCodes!;
const A = "https://example.service-now.com";

let c: TestCompanion;
let extToken: string;
let generationId: string;
const seenErrors: RawResponse[] = [];

beforeAll(async () => {
	c = await startTestCompanion();
	({ token: extToken } = await c.pair(EXT_ORIGIN, "contract"));
});
afterAll(async () => {
	await c.close();
	cleanupTempHomes();
});

function as(role: "mcp" | "ext" | "none", method: string, path: string, body?: unknown, origin?: string) {
	const promise =
		role === "mcp"
			? c.mcp({ method, path, body })
			: role === "ext"
				? c.ext(extToken, { method, path, body })
				: rawRequest(c.port, { method, path, body, headers: origin ? { origin } : {} });
	return promise.then((res) => {
		if (res.status >= 400) seenErrors.push(res);
		// Every response to an authenticated request is proven, except a 401.
		if (role !== "none" && res.status !== 401) expect(res.proven, `${method} ${path} ${res.status}`).toBe(true);
		return res;
	});
}

function conforms(name: string, res: RawResponse) {
	const op = operations[name];
	const spec = op.responses[String(res.status)];
	expect(spec, `${name} has no ${res.status} response in the contract: ${res.text}`).toBeDefined();
	if (spec.fields) expect(Object.keys(res.body).sort(), `${name} ${res.status} fields`).toEqual([...spec.fields].sort());
	if (spec.example) expect(Object.keys(spec.example).sort(), `${name} example fields`).toEqual([...(spec.fields ?? [])].sort());
	const items: any[] | undefined = res.body?.instances ?? res.body?.pairings ?? res.body?.intents;
	if (spec.itemFields && items) {
		expect(items.length).toBeGreaterThan(0);
		for (const item of items) expect(Object.keys(item).sort(), `${name} item fields`).toEqual([...spec.itemFields].sort());
	}
	for (const forbidden of spec.forbiddenFields ?? []) expect(res.text).not.toContain(`"${forbidden}"`);
}

function pathOf(name: string, query = "") {
	return operations[name].path!.replace(/\?.*$/, "") + query;
}

describe("companion conforms to credential-store-v3.json", () => {
	it("declares the versions the code uses", () => {
		expect(contract.contractVersion).toBe(CONTRACT_VERSION);
		expect(contract.schemaVersion).toBe(SCHEMA_VERSION);
	});

	it("health", async () => conforms("health", await as("none", "GET", "/health")));

	it("credentialWrite", async () => {
		const res = await as("ext", "POST", pathOf("credentialWrite"), { instanceUrl: A, token: "t", cookie: "c", userName: "u" });
		conforms("credentialWrite", res);
		// The extension rejects any other field set (extension/lib/companion.js).
		expect(Object.keys(res.body).sort()).toEqual(["generationId", "instanceUrl", "schemaVersion", "success"]);
		generationId = res.body.generationId;
	});

	it("companionStatus and bulkStatus", async () => {
		for (const role of ["mcp", "ext"] as const) {
			conforms("companionStatus", await as(role, "GET", pathOf("companionStatus")));
			conforms("bulkStatus", await as(role, "GET", pathOf("bulkStatus")));
		}
	});

	it("secretRead", async () => {
		const read = await as("mcp", "GET", pathOf("secretRead", `?instanceUrl=${encodeURIComponent(A)}`));
		conforms("secretRead", read);
		expect(Object.keys(openSealed(c.mcpToken, read)).sort()).toEqual(Object.keys(operations.secretRead.responses["200"].sealedPlaintextExample).sort());
		conforms("secretRead", await as("mcp", "GET", pathOf("secretRead", "?instanceUrl=https%3A%2F%2Fmissing.service-now.com")));
	});

	it("verification and staleUpdate", async () => {
		conforms("verification", await as("mcp", "POST", pathOf("verification"), { instanceUrl: A, generationId, statusCode: 200 }));
		const stale = await as("mcp", "POST", pathOf("verification"), { instanceUrl: A, generationId: "old", statusCode: 200 });
		expect(stale.status).toBe(409);
		expect(Object.keys(stale.body).sort()).toEqual([...operations.staleUpdate.responses["409"].fields!].sort());
	});

	it("pairingStart, pairingStatus, pairingComplete, unpair", async () => {
		const started = await as("mcp", "POST", pathOf("pairingStart"), { label: "second" });
		conforms("pairingStart", started);
		conforms("pairingStatus", await as("mcp", "GET", pathOf("pairingStatus", `?code=${started.body.code}`)));
		const { response: completed, proven, token } = await completePairing(c.port, started.body.code, EXT_ORIGIN);
		conforms("pairingComplete", completed);
		expect(proven).toBe(true);
		expect(token).toMatch(/^snmcp_ext_/);
		expect(Object.keys(completed.body).sort()).toEqual(["contractVersion", "pairingId", "sealedToken", "success"]);
		conforms("unpair", await as("mcp", "DELETE", pathOf("unpair", `?id=${completed.body.pairingId}`)));
	});

	it("captureIntentRegister, captureIntentList", async () => {
		conforms("captureIntentRegister", await as("mcp", "POST", pathOf("captureIntentRegister"), { instanceUrl: A }));
		const listed = await as("ext", "GET", pathOf("captureIntentList"));
		conforms("captureIntentList", listed);
		expect(Object.keys(listed.body.intents[0]).sort()).toEqual([...operations.captureIntentList.responses["200"].itemFields!].sort());
	});

	it("credentialDelete, rotateKey", async () => {
		conforms("rotateKey", await as("mcp", "POST", pathOf("rotateKey")));
		conforms("credentialDelete", await as("ext", "DELETE", pathOf("credentialDelete", `?instanceUrl=${encodeURIComponent(A)}`)));
	});

	it("enforces the declared roles on every operation", async () => {
		for (const [name, op] of Object.entries(operations)) {
			if (!op.method || !op.roles || op.roles.length === 0 || name === "shutdown" || name === "reset") continue;
			for (const role of ["mcp", "ext"] as const) {
				if (op.roles.includes(role)) continue;
				const res = await as(role, op.method, pathOf(name, "?instanceUrl=https%3A%2F%2Fx.service-now.com&code=AAAAAAAA"), op.method === "GET" || op.method === "DELETE" ? undefined : {});
				expect(res.status, `${name} as ${role}`).toBe(403);
				expect(res.body.error.code).toBe("forbidden_role");
			}
			const anonymous = await as("none", op.method, pathOf(name), op.method === "POST" ? {} : undefined);
			expect(anonymous.status, `${name} without a token`).toBe(401);
		}
	});

	it("reset and shutdown (last: they end the session)", async () => {
		conforms("reset", await as("mcp", "POST", pathOf("reset"), { confirm: true }));
		const res = await as("mcp", "POST", pathOf("shutdown"));
		conforms("shutdown", res);
		await c.handle.closed;
	});

	it("every error seen uses the envelope and the table's status", () => {
		expect(seenErrors.length).toBeGreaterThan(0);
		for (const res of seenErrors) {
			expect(Object.keys(res.body).sort()).toEqual([...operations.structuredError.fields!].sort());
			expect(Object.keys(res.body.error).sort()).toEqual([...operations.structuredError.errorFields!].sort());
			expect(errorCodes[res.body.error.code], res.text).toBe(res.status);
		}
	});
});

describe("error-code table matches the companion source", () => {
	const dir = import.meta.dirname;
	const source = readdirSync(dir)
		.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
		.map((f) => readFileSync(join(dir, f), "utf8"))
		.join("\n");

	it("lists every literal code with its status", () => {
		const pairs: [string, number][] = [];
		for (const m of source.matchAll(/httpError\(\s*(\d{3}),\s*"([a-z_]+)"/g)) pairs.push([m[2], Number(m[1])]);
		for (const m of source.matchAll(/send\(\s*res,\s*(\d{3}),\s*errorBody\(\s*"([a-z_]+)"/g)) pairs.push([m[2], Number(m[1])]);
		for (const m of source.matchAll(/new AuthFailure\(\s*(\d{3}),\s*"([a-z_]+)"/g)) pairs.push([m[2], Number(m[1])]);
		for (const m of source.matchAll(/new PairingError\(\s*"([a-z_]+)",\s*(\d{3})/g)) pairs.push([m[1], Number(m[2])]);
		for (const m of source.matchAll(/new StoreError\(\s*"([a-z_]+)"[\s\S]*?,\s*(\d{3})\s*[,)]/g)) pairs.push([m[1], Number(m[2])]);
		expect(pairs.length).toBeGreaterThan(15);
		for (const [code, status] of pairs) expect(errorCodes[code as keyof typeof errorCodes], code).toBe(status);
	});

	it("has no code the companion never produces", () => {
		for (const code of Object.keys(errorCodes)) expect(source, code).toContain(`"${code}"`);
	});
});
