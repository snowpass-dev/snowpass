import { describe, expect, it } from "vitest";
import {
	CROCKFORD_ALPHABET,
	PairingError,
	PairingManager,
	formatPairingCode,
	generatePairingCode,
	normalizePairingCode
} from "./pairing.js";
import { newNonce, pairingCodeProof } from "./protocol.js";

const CODE = "K7QFM2XD9WTA";
const PRINTED = "47600-K7QF-M2XD-9WTA";

function manager(options: { now?: () => number; code?: string } = {}) {
	return new PairingManager({ port: 47600, now: options.now, generate: () => options.code ?? CODE });
}

/** What the extension sends for a code it was given. */
function proofFor(code12: string): [string, string] {
	const nonce = newNonce();
	return [nonce, pairingCodeProof(code12, nonce)];
}

function errorOf(fn: () => unknown): PairingError {
	try {
		fn();
	} catch (error) {
		return error as PairingError;
	}
	throw new Error("expected a PairingError");
}

describe("pairing codes", () => {
	it("are 12 Crockford base32 characters (60 bits, no I, L, O, U)", () => {
		expect(CROCKFORD_ALPHABET).toHaveLength(32);
		expect(CROCKFORD_ALPHABET).not.toMatch(/[ILOU]/);
		for (let i = 0; i < 50; i++) expect(generatePairingCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
		expect(formatPairingCode(47600, CODE)).toBe(PRINTED);
	});

	it("normalize the printed form, the bare form and Crockford look-alikes", () => {
		expect(normalizePairingCode(PRINTED)).toEqual({ port: 47600, code: CODE });
		expect(normalizePairingCode(" 47600 k7qf m2xd 9wta ")).toEqual({ port: 47600, code: CODE });
		expect(normalizePairingCode("47600-K7QFM2XD9WTA")).toEqual({ port: 47600, code: CODE });
		expect(normalizePairingCode("K7QF-M2XD-9WTA")).toEqual({ port: null, code: CODE });
		expect(normalizePairingCode("k7qfm2xd9wta")).toEqual({ port: null, code: CODE });
		expect(normalizePairingCode("K7QF-MLXO-9WTI")).toEqual({ port: null, code: "K7QFM1X09WT1" });
		for (const bad of [
			"",
			"K7QF",
			"K7QF-M2XD",
			"47600-K7QF-M2XD",
			"47600-K7QF-M2XD-9WTU",
			"0-K7QF-M2XD-9WTA",
			"70000-K7QF-M2XD-9WTA",
			"K7QF-M2XD-9WTA-EXTRA",
			42,
			null,
			"x".repeat(100)
		]) {
			expect(normalizePairingCode(bad), String(bad)).toBeNull();
		}
	});
});

describe("PairingManager", () => {
	it("issues one active code at a time, printed with the port, valid five minutes", () => {
		let now = 0;
		const codes = ["AAAAAAAAAAAA", "BBBBBBBBBBBB"];
		const pairing = new PairingManager({ port: 47600, now: () => now, generate: () => codes.shift()! });
		const first = pairing.start("Work");
		expect(first).toEqual({ code: "47600-AAAA-AAAA-AAAA", expiresAt: new Date(5 * 60 * 1000).toISOString() });
		const second = pairing.start(null);
		expect(second.code).toBe("47600-BBBB-BBBB-BBBB");
		// The replaced code is no longer pending and no longer accepted.
		expect(pairing.state(first.code)).toBe("expired");
		expect(errorOf(() => pairing.consume(...proofFor("AAAAAAAAAAAA"))).code).toBe("pairing_code_invalid");
		expect(pairing.consume(...proofFor("BBBBBBBBBBBB"))).toEqual({ code: "BBBBBBBBBBBB", label: null });
	});

	it("reads the port lazily so a code started before binding prints the bound port", () => {
		let port = 0;
		const pairing = new PairingManager({ port: () => port, generate: () => CODE });
		port = 51000;
		expect(pairing.start(null).code).toBe("51000-K7QF-M2XD-9WTA");
	});

	it("accepts only a proof of the code, never the code or a proof bound to another nonce", () => {
		const pairing = manager();
		pairing.start("L");
		const [nonce, proof] = proofFor(CODE);
		expect(errorOf(() => pairing.consume(nonce, CODE)).code).toBe("pairing_code_invalid");
		expect(errorOf(() => pairing.consume(newNonce(), proof)).code).toBe("pairing_code_invalid");
		expect(errorOf(() => pairing.consume("short", proof)).code).toBe("pairing_code_invalid");
		expect(errorOf(() => pairing.consume(nonce, undefined)).code).toBe("pairing_code_invalid");
		expect(pairing.consume(nonce, proof)).toEqual({ code: CODE, label: "L" });
	});

	it("expires after the TTL with 410", () => {
		let now = 0;
		const pairing = manager({ now: () => now });
		const { code } = pairing.start(null);
		expect(pairing.state(code)).toBe("pending");
		now = 5 * 60 * 1000 + 1;
		expect(pairing.state(code)).toBe("expired");
		const error = errorOf(() => pairing.consume(...proofFor(CODE)));
		expect(error.code).toBe("pairing_code_expired");
		expect(error.httpStatus).toBe(410);
	});

	it("never burns the code: malformed requests are not counted, wrong proofs turn 429 after five", () => {
		const pairing = manager();
		const { code } = pairing.start(null);
		for (let i = 0; i < 50; i++) {
			expect(errorOf(() => pairing.consume(newNonce(), "garbage")).code).toBe("pairing_code_invalid");
		}
		for (let i = 0; i < 5; i++) {
			expect(errorOf(() => pairing.consume(...proofFor("AAAAAAAAAAAA"))).code).toBe("pairing_code_invalid");
		}
		const sixth = errorOf(() => pairing.consume(...proofFor("AAAAAAAAAAAA")));
		expect(sixth.code).toBe("pairing_rate_limited");
		expect(sixth.httpStatus).toBe(429);
		expect(pairing.state(code)).toBe("pending");
		expect(pairing.consume(...proofFor(CODE))).toEqual({ code: CODE, label: null });
	});

	it("is single use: the first valid proof consumes the code synchronously", () => {
		const pairing = manager();
		const { code } = pairing.start(null);
		const a = proofFor(CODE);
		const b = proofFor(CODE);
		const results = [a, b].map((args) => {
			try {
				return pairing.consume(...args).code;
			} catch (error) {
				return (error as PairingError).code;
			}
		});
		expect(results).toEqual([CODE, "pairing_code_invalid"]);
		pairing.markCompleted(CODE, "pairing-1");
		expect(pairing.state(code)).toBe("paired");
	});

	it("reports a consumed code whose pairing failed as expired after forget()", () => {
		const pairing = manager();
		const { code } = pairing.start(null);
		pairing.consume(...proofFor(CODE));
		pairing.forget(CODE);
		expect(pairing.state(code)).toBe("expired");
	});

	it("answers invalid when nothing is in progress and null state for a malformed code", () => {
		const pairing = manager();
		expect(errorOf(() => pairing.consume(...proofFor(CODE))).httpStatus).toBe(400);
		expect(pairing.state("nope")).toBeNull();
		expect(pairing.state(PRINTED)).toBe("expired");
	});
});
