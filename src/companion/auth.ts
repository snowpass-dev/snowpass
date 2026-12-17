/**
 * Principals, HMAC request authentication and pairings.
 *
 *   mcp  secret = mcp.token (`snmcp_mcp_…`, 0600, created once with O_EXCL and
 *        never overwritten); SNC_COMPANION_TOKEN overrides it on both sides.
 *        Principal id "mcp".
 *   ext  secret = the token issued at pairing (`snmcp_ext_…`). Principal id =
 *        pairingId. The companion keeps ONLY authKey = HMAC(token,
 *        "snmcp-auth-v1"), inside the encrypted store document, pinned to the
 *        extension Origin.
 *
 * Requests are authenticated in two steps: `precheck` (header shape, known
 * id, clock window) before the body is read, then `verify` (signature over
 * method, raw request-target, ts, nonce and body digest; nonce never seen
 * before). A request without a well-formed, in-window header for a known
 * principal is refused before any body is read; one that passes the precheck
 * (the id "mcp" is public) may make the companion buffer up to MAX_BODY_BYTES
 * before its signature fails.
 *
 * Replay: the nonce cache lives in memory, so a request signed before this
 * process started (ts earlier than its start, minus BOOT_SKEW_MS) is refused:
 * a request captured by a squatter or sent to an earlier companion cannot be
 * replayed against a freshly started one.
 * See protocol.ts for the exact strings.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { EXT_TOKEN_PREFIX, MAX_PAIRINGS, MCP_TOKEN_PREFIX } from "./constants.js";
import { enforceFileMode, readFileIfExists, removeIfExists, writeFileExclusive } from "./fsutil.js";
import {
	AUTH_WINDOW_MS,
	MCP_PRINCIPAL_ID,
	b64url,
	deriveAuthKey,
	deriveSealKey,
	fromB64url,
	parseAuthorization,
	verifyRequestSignature,
	type AuthorizationParts,
	type Bytes
} from "./protocol.js";

export type Role = "mcp" | "ext";

/** A pairing as kept in the encrypted store document (`pairings[<id>]`). */
export interface StoredPairing {
	label: string | null;
	extensionOrigin: string;
	/** base64url HMAC-SHA256(token, "snmcp-auth-v1"); the token itself is never kept. */
	authKey: string;
	pairedAt: string;
	lastSeenAt: string | null;
}

export interface PairingRecord extends StoredPairing {
	id: string;
}

/** Public view of a pairing (never the auth key). */
export type PairingSummary = Omit<PairingRecord, "authKey">;

export interface Principal {
	role: Role;
	id: string;
	authKey: Buffer;
	sealKey: Buffer;
	pairing?: PairingRecord;
}

/** Where pairings persist: the encrypted credential store document. */
export interface PairingPersistence {
	/** A copy of the stored pairings. */
	listPairings(): Record<string, StoredPairing>;
	/** Replace every stored pairing (one encrypted write). */
	savePairings(pairings: Record<string, StoredPairing>): Promise<void>;
}

/** Minimum secret length after the prefix (32 random bytes encode to 43). */
export const MIN_TOKEN_SECRET_LENGTH = 32;

export function generateToken(prefix: string): string {
	return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** Tokens are opaque: a known prefix, then at least 32 printable non-space characters. */
export function isValidToken(value: string, prefix: string): boolean {
	return (
		value.startsWith(prefix) &&
		value.length - prefix.length >= MIN_TOKEN_SECRET_LENGTH &&
		value.length <= 512 &&
		/^[\x21-\x7e]+$/.test(value)
	);
}

export class McpTokenError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "McpTokenError";
	}
}

/**
 * Read or create mcp.token. SNC_COMPANION_TOKEN, when set, is used instead
 * (and must be `snmcp_mcp_` + at least 32 characters). An existing file is
 * never overwritten: a malformed one is a fatal, actionable error.
 */
export async function loadMcpToken(
	file: string,
	env: NodeJS.ProcessEnv = process.env
): Promise<string> {
	const override = env.SNC_COMPANION_TOKEN?.trim();
	if (override) {
		if (!isValidToken(override, MCP_TOKEN_PREFIX)) {
			throw new McpTokenError(
				`SNC_COMPANION_TOKEN must start with "${MCP_TOKEN_PREFIX}" followed by at least ${MIN_TOKEN_SECRET_LENGTH} characters.`
			);
		}
		return override;
	}
	for (let attempt = 0; attempt < 3; attempt++) {
		const existing = await readFileIfExists(file);
		if (existing !== null) {
			const token = existing.trim();
			if (token === "" && attempt < 2) {
				// Another process created it and is still writing: look again.
				await new Promise((resolve) => setTimeout(resolve, 50));
				continue;
			}
			if (!isValidToken(token, MCP_TOKEN_PREFIX)) {
				throw new McpTokenError(
					`${file} does not contain a valid MCP token. It is never overwritten automatically: delete it and start the companion again to create a new one (MCP clients pick the new one up on their next request).`
				);
			}
			await enforceFileMode(file);
			return token;
		}
		const token = generateToken(MCP_TOKEN_PREFIX);
		if (await writeFileExclusive(file, `${token}\n`)) return token;
	}
	throw new McpTokenError(`Could not read or create ${file}.`);
}

/** Remove the auth key before a record leaves the process. */
export function summarizePairing(record: PairingRecord): PairingSummary {
	const { authKey: _key, ...summary } = record;
	return summary;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);
const isIsoOrNull = (v: unknown) =>
	v === null || (typeof v === "string" && !Number.isNaN(Date.parse(v)));

/** A stored pairing, or null when malformed (dropped, never fatal for the store). */
export function normalizeStoredPairing(value: unknown): StoredPairing | null {
	if (!isObject(value)) return null;
	const key = fromB64url(value.authKey);
	if (!key || key.length !== 32) return null;
	if (typeof value.extensionOrigin !== "string") return null;
	if (!(value.label === null || value.label === undefined || typeof value.label === "string"))
		return null;
	if (typeof value.pairedAt !== "string" || Number.isNaN(Date.parse(value.pairedAt))) return null;
	const lastSeenAt = value.lastSeenAt ?? null;
	if (!isIsoOrNull(lastSeenAt)) return null;
	return {
		label: (value.label as string | null | undefined) ?? null,
		extensionOrigin: value.extensionOrigin,
		authKey: value.authKey as string,
		pairedAt: value.pairedAt,
		lastSeenAt: lastSeenAt as string | null
	};
}

/** The 401 every authentication failure answers with (no detail). */
export class AuthFailure {
	constructor(
		readonly status: 401 | 429,
		readonly code: "unauthorized" | "rate_limited",
		readonly message: string
	) {}
}

const UNAUTHORIZED = new AuthFailure(401, "unauthorized", "Request authentication failed");
const RATE_LIMITED = new AuthFailure(
	429,
	"rate_limited",
	"Too many requests in the replay window; retry shortly"
);

export interface PrecheckedRequest {
	parts: AuthorizationParts;
	principal: Principal;
}

export interface AuthRegistryOptions {
	mcpTokenFile: string;
	store: PairingPersistence;
	env?: NodeJS.ProcessEnv;
	/** Timestamps for pairedAt/lastSeenAt. */
	now?: () => Date;
	/** Clock for the request ts window and the replay cache (default Date.now). */
	clock?: () => number;
	/** Plaintext pairing file of earlier builds; removed when found. */
	legacyStateFile?: string;
	/** Hard cap on remembered nonces; past it requests answer 429 instead of evicting. */
	maxNonces?: number;
	onEvict?: (pairing: PairingSummary) => void;
}

/** Clock allowance below the start time for requests signed just as the registry opened. */
export const BOOT_SKEW_MS = 1_000;

/** Principals, the replay cache and pairings for one companion process. */
export class AuthRegistry {
	private readonly mcp: Principal;
	private pairings = new Map<string, PairingRecord>();
	private readonly nonces = new Map<string, number>();
	private readonly now: () => Date;
	private readonly clock: () => number;
	private readonly maxNonces: number;
	/** Requests signed earlier than this were not sent to this process. */
	private readonly bootMs: number;
	private dirty = false;
	private flushTimer: NodeJS.Timeout | undefined;

	private constructor(
		mcpToken: string,
		private readonly options: AuthRegistryOptions
	) {
		const authKey = deriveAuthKey(mcpToken);
		this.mcp = { role: "mcp", id: MCP_PRINCIPAL_ID, authKey, sealKey: deriveSealKey(authKey) };
		this.now = options.now ?? (() => new Date());
		this.clock = options.clock ?? Date.now;
		this.maxNonces = options.maxNonces ?? 20_000;
		this.bootMs = this.clock();
		for (const [id, stored] of Object.entries(options.store.listPairings())) {
			const pairing = normalizeStoredPairing(stored);
			if (pairing && id !== MCP_PRINCIPAL_ID) this.pairings.set(id, { id, ...pairing });
		}
	}

	static async open(options: AuthRegistryOptions): Promise<AuthRegistry> {
		const token = await loadMcpToken(options.mcpTokenFile, options.env);
		if (options.legacyStateFile) {
			// Earlier builds kept pairing token digests in plaintext state.json. Those
			// pairings cannot sign requests: drop the file; the extension re-pairs.
			await removeIfExists(options.legacyStateFile).catch(() => undefined);
		}
		return new AuthRegistry(token, options);
	}

	private principalFor(id: string): Principal | null {
		if (id === MCP_PRINCIPAL_ID) return this.mcp;
		const pairing = this.pairings.get(id);
		if (!pairing) return null;
		const authKey = Buffer.from(pairing.authKey, "base64url");
		return { role: "ext", id, authKey, sealKey: deriveSealKey(authKey), pairing };
	}

	/** Header shape, known principal, clock window. Runs before any body is read. */
	precheck(header: unknown): PrecheckedRequest | AuthFailure {
		const parts = parseAuthorization(header);
		if (!parts) return UNAUTHORIZED;
		if (Math.abs(this.clock() - parts.ts) > AUTH_WINDOW_MS) return UNAUTHORIZED;
		if (parts.ts < this.bootMs - BOOT_SKEW_MS) return UNAUTHORIZED;
		const principal = this.principalFor(parts.id);
		if (!principal) return UNAUTHORIZED;
		return { parts, principal };
	}

	/** Signature and replay check over the exact request; records the nonce. */
	verify(
		pre: PrecheckedRequest,
		request: { method: string; target: string; body: Bytes }
	): Principal | AuthFailure {
		const { parts, principal } = pre;
		if (
			!verifyRequestSignature(
				principal.authKey,
				{ ...request, ts: parts.ts, nonce: parts.nonce },
				parts.sig
			)
		) {
			return UNAUTHORIZED;
		}
		const now = this.clock();
		const key = `${parts.id} ${parts.nonce}`;
		const seen = this.nonces.get(key);
		if (seen !== undefined && seen >= now) return UNAUTHORIZED;
		if (this.nonces.size >= this.maxNonces) {
			this.pruneNonces(now);
			if (this.nonces.size >= this.maxNonces) return RATE_LIMITED;
		}
		// Past ts + window the ts check alone rejects a replay, so the entry can go.
		this.nonces.set(key, parts.ts + AUTH_WINDOW_MS);
		if (this.nonces.size % 256 === 0) this.pruneNonces(now);
		return principal;
	}

	private pruneNonces(now: number): void {
		for (const [key, expires] of this.nonces) if (expires < now) this.nonces.delete(key);
	}

	/** Record activity for a pairing; persisted lazily (each persist re-encrypts the store). */
	touch(pairing: PairingRecord): void {
		const current = this.pairings.get(pairing.id);
		if (!current) return;
		current.lastSeenAt = this.now().toISOString();
		this.dirty = true;
		if (!this.flushTimer) {
			this.flushTimer = setTimeout(() => {
				this.flushTimer = undefined;
				void this.flush().catch(() => undefined);
			}, 30_000);
			this.flushTimer.unref();
		}
	}

	list(): PairingSummary[] {
		return [...this.pairings.values()].map(summarizePairing);
	}

	get count(): number {
		return this.pairings.size;
	}

	/**
	 * Issue a new pairing. At the limit, the pairing with the oldest activity
	 * (lastSeenAt, else pairedAt) is evicted first. The record is added
	 * synchronously; the encrypted write follows.
	 */
	async add(
		extensionOrigin: string,
		label: string | null
	): Promise<{ token: string; pairing: PairingRecord; evicted: PairingSummary | null }> {
		const removed: PairingRecord[] = [];
		while (this.pairings.size >= MAX_PAIRINGS) {
			const oldest = [...this.pairings.values()].sort(
				(a, b) =>
					Date.parse(a.lastSeenAt ?? a.pairedAt) - Date.parse(b.lastSeenAt ?? b.pairedAt)
			)[0];
			this.pairings.delete(oldest.id);
			removed.push(oldest);
		}
		const token = generateToken(EXT_TOKEN_PREFIX);
		const pairing: PairingRecord = {
			id: randomUUID(),
			label,
			extensionOrigin,
			authKey: b64url(deriveAuthKey(token)),
			pairedAt: this.now().toISOString(),
			lastSeenAt: null
		};
		this.pairings.set(pairing.id, pairing);
		try {
			await this.save();
		} catch (error) {
			// Nothing changed on disk: undo the new pairing AND the evictions.
			this.pairings.delete(pairing.id);
			for (const record of removed) this.pairings.set(record.id, record);
			throw error;
		}
		const evicted = removed.length > 0 ? summarizePairing(removed[removed.length - 1]) : null;
		for (const record of removed) this.options.onEvict?.(summarizePairing(record));
		return { token, pairing, evicted };
	}

	/** Remove pairings by id (or all with `ids === "all"`); resolves the count removed. */
	async remove(ids: string[] | "all"): Promise<number> {
		const before = this.pairings.size;
		if (ids === "all") this.pairings.clear();
		else for (const id of ids) this.pairings.delete(id);
		const removed = before - this.pairings.size;
		if (removed > 0) await this.save();
		return removed;
	}

	/** Forget pairings without persisting (the store was cleared underneath us). */
	forgetAll(): number {
		const removed = this.pairings.size;
		this.pairings.clear();
		this.dirty = false;
		return removed;
	}

	async flush(): Promise<void> {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		if (this.dirty) await this.save();
	}

	private async save(): Promise<void> {
		this.dirty = false;
		const out: Record<string, StoredPairing> = {};
		for (const { id, ...stored } of this.pairings.values()) out[id] = { ...stored };
		await this.options.store.savePairings(out);
	}
}
