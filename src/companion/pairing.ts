/**
 * Pairing codes: 12 Crockford base32 characters (60 bits), printed
 * `<port>-XXXX-XXXX-XXXX`.
 *
 * One code is active at a time (starting a new one replaces it). A code lives
 * PAIRING_TTL_MS and is single use. The code itself never crosses the socket: the extension proves it
 * knows the code with codeProof = HMAC(UTF-8(code12), "snmcp-pair-v1\n" +
 * clientNonce) (see protocol.ts). Consumption is synchronous, so two
 * concurrent completes with the right proof yield exactly one success.
 *
 * Wrong attempts never burn the code: pairing/complete is unauthenticated, so
 * burning would let any local process lock the user out with a few junk
 * posts. Guessing is hopeless anyway: 60 bits against a 5-minute lifetime at
 * HTTP speed leaves a success chance below 2^-36. A correct proof always
 * succeeds; malformed requests are not counted; after PAIRING_MAX_ATTEMPTS
 * wrong proofs, further wrong ones answer 429 pairing_rate_limited (a hint
 * that something is guessing) while the code stays valid.
 */
import { randomInt } from "node:crypto";
import { PAIRING_MAX_ATTEMPTS, PAIRING_TTL_MS } from "./constants.js";
import { constantTimeEqual, fromB64url, verifyPairingCodeProof } from "./protocol.js";

export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const PAIRING_CODE_LENGTH = 12;
const GROUP = "[0-9A-HJKMNP-TV-Z]{4}";
const WITH_PORT = new RegExp(`^(\\d{1,5})-(${GROUP})-?(${GROUP})-?(${GROUP})$`);
const BARE = new RegExp(`^(${GROUP})-?(${GROUP})-?(${GROUP})$`);

export type PairingState = "pending" | "paired" | "expired";

export class PairingError extends Error {
	constructor(
		readonly code: "pairing_code_invalid" | "pairing_code_expired" | "pairing_rate_limited",
		readonly httpStatus: number,
		message: string
	) {
		super(message);
		this.name = "PairingError";
	}
}

export function generatePairingCode(): string {
	let code = "";
	for (let i = 0; i < PAIRING_CODE_LENGTH; i++)
		code += CROCKFORD_ALPHABET[randomInt(CROCKFORD_ALPHABET.length)];
	return code;
}

export function formatPairingCode(port: number, code: string): string {
	return `${port}-${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}`;
}

/**
 * Normalize a code to `{ port, code }` (code = the 12 bare characters), or
 * null when it is not shaped like a pairing code. `port` is null for the bare
 * form. Case, spaces/underscores, and the look-alikes I/L→1 and O→0 are
 * forgiven, exactly as the extension does.
 */
export function normalizePairingCode(input: unknown): { port: number | null; code: string } | null {
	if (typeof input !== "string" || input.length > 64) return null;
	const compact = input
		.trim()
		.toUpperCase()
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/[IL]/g, "1")
		.replace(/O/g, "0");
	const withPort = WITH_PORT.exec(compact);
	if (withPort) {
		const port = Number(withPort[1]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		return { port, code: withPort[2] + withPort[3] + withPort[4] };
	}
	const bare = BARE.exec(compact);
	if (bare) return { port: null, code: bare[1] + bare[2] + bare[3] };
	return null;
}

interface ActiveCode {
	code: string;
	label: string | null;
	expiresAt: number;
	attempts: number;
}

export interface PairingManagerOptions {
	port: number | (() => number);
	now?: () => number;
	ttlMs?: number;
	maxAttempts?: number;
	generate?: () => string;
}

const CLIENT_NONCE = /^[A-Za-z0-9_-]{22}$/;

/** The single active code plus a short memory of codes that completed. */
export class PairingManager {
	private active: ActiveCode | null = null;
	private readonly completed = new Map<string, { pairingId: string | null; at: number }>();
	private readonly now: () => number;
	private readonly ttlMs: number;
	private readonly maxAttempts: number;
	private readonly generate: () => string;

	constructor(private readonly options: PairingManagerOptions) {
		this.now = options.now ?? Date.now;
		this.ttlMs = options.ttlMs ?? PAIRING_TTL_MS;
		this.maxAttempts = options.maxAttempts ?? PAIRING_MAX_ATTEMPTS;
		this.generate = options.generate ?? generatePairingCode;
	}

	private get port(): number {
		return typeof this.options.port === "function" ? this.options.port() : this.options.port;
	}

	/** Start a new code, replacing any active one. */
	start(label: string | null): { code: string; expiresAt: string } {
		const code = this.generate();
		const expiresAt = this.now() + this.ttlMs;
		this.active = { code, label, expiresAt, attempts: 0 };
		return {
			code: formatPairingCode(this.port, code),
			expiresAt: new Date(expiresAt).toISOString()
		};
	}

	state(input: unknown): PairingState | null {
		const parsed = normalizePairingCode(input);
		if (!parsed) return null;
		if (this.completed.has(parsed.code)) return "paired";
		const active = this.active;
		if (active && equalCodes(active.code, parsed.code)) {
			return this.now() > active.expiresAt ? "expired" : "pending";
		}
		return "expired";
	}

	/**
	 * Check a completion proof against the active code and CONSUME the code on
	 * success, synchronously (no await between the check and the consumption),
	 * so concurrent completes cannot both succeed. Resolves the code (needed to
	 * seal the token and prove the response) and its label.
	 */
	consume(clientNonce: unknown, codeProof: unknown): { code: string; label: string | null } {
		const active = this.active;
		if (!active) {
			throw new PairingError(
				"pairing_code_invalid",
				400,
				'No pairing is in progress. Run "servicenow-mcp companion pair".'
			);
		}
		if (this.now() > active.expiresAt) {
			throw new PairingError(
				"pairing_code_expired",
				410,
				"The pairing code expired; start a new pairing."
			);
		}
		const wellFormed =
			typeof clientNonce === "string" &&
			CLIENT_NONCE.test(clientNonce) &&
			fromB64url(clientNonce) !== null &&
			typeof codeProof === "string" &&
			fromB64url(codeProof)?.length === 32;
		if (!wellFormed) {
			throw new PairingError(
				"pairing_code_invalid",
				400,
				"The pairing request is malformed."
			);
		}
		if (!verifyPairingCodeProof(active.code, clientNonce, codeProof)) {
			active.attempts += 1;
			if (active.attempts > this.maxAttempts) {
				throw new PairingError(
					"pairing_rate_limited",
					429,
					"Too many wrong pairing codes were tried; check the code and try again."
				);
			}
			throw new PairingError("pairing_code_invalid", 400, "The pairing code is not valid.");
		}
		this.active = null;
		this.remember(active.code, null);
		return { code: active.code, label: active.label };
	}

	/** Record the pairing a consumed code produced (pairing/status then answers "paired"). */
	markCompleted(code: string, pairingId: string): void {
		this.remember(code, pairingId);
	}

	/** A consumed code whose pairing could not be issued: report it as expired. */
	forget(code: string): void {
		this.completed.delete(code);
	}

	private remember(code: string, pairingId: string | null): void {
		this.completed.set(code, { pairingId, at: this.now() });
		const cutoff = this.now() - 2 * this.ttlMs;
		for (const [key, value] of this.completed)
			if (value.at < cutoff) this.completed.delete(key);
	}
}

function equalCodes(a: string, b: string): boolean {
	return constantTimeEqual(Buffer.from(a), Buffer.from(b));
}
