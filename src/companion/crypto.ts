/**
 * Encryption at rest for the companion store.
 *
 * The whole plaintext document (hostnames included) is sealed with
 * AES-256-GCM: a fresh 12-byte IV per write, and the canonical JSON of the
 * envelope header {format, version, alg, keySource, keyId, kdf} as AAD, so a
 * header edited on disk fails authentication like any other tamper.
 *
 * Key precedence for new keys (KeyManager.preferredSource):
 *   1. SNC_COMPANION_KEY         base64 of exactly 32 bytes        (env-key)
 *   2. SNC_COMPANION_PASSPHRASE  scrypt N=2^17 r=8 p=1, salt in kdf (env-passphrase)
 *   3. OS keychain via @napi-rs/keyring, service "servicenow-mcp",
 *      account "store-key-<keyId>" — default on macOS/Windows; on Linux only
 *      with SNC_COMPANION_KEYCHAIN=1. SNC_COMPANION_KEYCHAIN=0 disables it.
 *   4. a 0600 key file (store.key) holding keys by keyId          (file)
 *
 * Loading resolves the key named by the envelope's own keySource + keyId, so
 * an interrupted key rotation (new key saved, store not yet replaced) still
 * opens with the old key. A key that cannot be produced — its source is not
 * configured or not loadable in this process, the source has no such key, or
 * the configured key is a different one — is a KeyUnavailableError, and the
 * companion refuses to start rather than discard the store. Keys never move
 * between sources implicitly: only an explicit rotate-key does that.
 *
 * Threat model: protects the store against disk theft, backups and sync
 * services. It does not protect against malware running as the same user.
 */
import {
	createCipheriv,
	createDecipheriv,
	createHmac,
	randomBytes,
	scrypt as scryptCallback,
	type ScryptOptions
} from "node:crypto";
import {
	atomicWrite,
	enforceFileMode,
	readFileIfExists,
	removeIfExists,
	writeFileExclusive
} from "./fsutil.js";
import { loadNapiKeychain, type KeychainBackend, type KeychainLoader } from "./keychain.js";

export type KeySource = "keychain" | "file" | "env-key" | "env-passphrase";
export const KEY_SOURCES: readonly KeySource[] = ["keychain", "file", "env-key", "env-passphrase"];

export interface ScryptKdf {
	name: "scrypt";
	salt: string;
	N: number;
	r: number;
	p: number;
}

export interface EnvelopeHeader {
	format: typeof ENVELOPE_FORMAT;
	version: 1;
	alg: "A256GCM";
	keySource: KeySource;
	keyId: string;
	kdf: ScryptKdf | null;
}

export interface Envelope extends EnvelopeHeader {
	iv: string;
	tag: string;
	ciphertext: string;
	writtenAt: string;
}

/** A usable data key plus the header facts that describe it. */
export interface StoreKey {
	key: Buffer;
	keyId: string;
	keySource: KeySource;
	kdf: ScryptKdf | null;
}

export const ENVELOPE_FORMAT = "servicenow-mcp-store";
export const SCRYPT_PARAMS = { N: 131072, r: 8, p: 1 } as const;
/** Bounds for kdf parameters read from disk (a tampered header must not exhaust memory). */
export const SCRYPT_LIMITS = { minLogN: 14, maxLogN: 20, maxR: 16, maxP: 4 } as const;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * A store envelope that cannot be parsed or authenticated. `unsupported`
 * (a newer envelope version) is fatal like a missing key; `malformed` and
 * `tamper` are corruption, which the store quarantines without deleting.
 */
export class EnvelopeError extends Error {
	constructor(
		readonly reason: "malformed" | "tamper" | "unsupported",
		message: string
	) {
		super(message);
		this.name = "EnvelopeError";
	}
}

/**
 * The key an envelope names cannot be produced. Always fatal for the
 * companion: the store is left untouched and startup is refused.
 *   unavailable  the source is not configured or not loadable here (env var
 *                unset, keychain disabled or its native module missing)
 *   missing      the source answered and has no such key
 *   mismatch     the configured key/passphrase is not the one the store uses
 *   error        the source failed (for example a locked or denied keychain)
 */
export type KeyUnavailableReason = "unavailable" | "missing" | "mismatch" | "error";

export class KeyUnavailableError extends Error {
	constructor(
		readonly reason: KeyUnavailableReason,
		message: string,
		options?: { cause?: unknown }
	) {
		super(message, options);
		this.name = "KeyUnavailableError";
	}
}

/** A key configuration the user must fix (for example a malformed SNC_COMPANION_KEY). */
export class KeyConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "KeyConfigError";
	}
}

/** Hex of the first 8 bytes of HMAC-SHA256(key, "keyid"). */
export function computeKeyId(key: Buffer): string {
	return createHmac("sha256", key).update("keyid").digest().subarray(0, 8).toString("hex");
}

/** JSON with object keys sorted at every depth. */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const entries = Object.keys(value as Record<string, unknown>)
		.sort()
		.map(
			(key) =>
				`${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
		);
	return `{${entries.join(",")}}`;
}

export function headerAad(header: EnvelopeHeader): Buffer {
	const { format, version, alg, keySource, keyId, kdf } = header;
	return Buffer.from(canonicalJson({ format, version, alg, keySource, keyId, kdf }), "utf8");
}

export function encryptDocument(plaintext: string, key: StoreKey, writtenAt: string): Envelope {
	const header: EnvelopeHeader = {
		format: ENVELOPE_FORMAT,
		version: 1,
		alg: "A256GCM",
		keySource: key.keySource,
		keyId: key.keyId,
		kdf: key.kdf
	};
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", key.key, iv, { authTagLength: TAG_BYTES });
	cipher.setAAD(headerAad(header));
	const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	return {
		...header,
		iv: iv.toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		ciphertext: ciphertext.toString("base64"),
		writtenAt
	};
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);
const isB64 = (v: unknown): v is string =>
	typeof v === "string" && /^[A-Za-z0-9+/]*={0,2}$/.test(v);

const isPowerOfTwoInRange = (n: unknown, minLog: number, maxLog: number): boolean =>
	Number.isInteger(n) &&
	(n as number) >= 2 ** minLog &&
	(n as number) <= 2 ** maxLog &&
	((n as number) & ((n as number) - 1)) === 0;

const inRange = (n: unknown, max: number): boolean =>
	Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max;

function parseKdf(value: unknown): ScryptKdf | null {
	if (value === null) return null;
	if (
		!isObject(value) ||
		value.name !== "scrypt" ||
		!isB64(value.salt) ||
		Buffer.from(value.salt as string, "base64").length < 16 ||
		!isPowerOfTwoInRange(value.N, SCRYPT_LIMITS.minLogN, SCRYPT_LIMITS.maxLogN) ||
		!inRange(value.r, SCRYPT_LIMITS.maxR) ||
		!inRange(value.p, SCRYPT_LIMITS.maxP)
	) {
		throw new EnvelopeError("malformed", "Store envelope has a malformed or out-of-range kdf");
	}
	return {
		name: "scrypt",
		salt: value.salt,
		N: value.N as number,
		r: value.r as number,
		p: value.p as number
	};
}

/** Parse and shape-check a store envelope. Never decrypts. */
export function parseEnvelope(raw: string): Envelope {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new EnvelopeError("malformed", "Store file is not JSON");
	}
	if (!isObject(parsed)) throw new EnvelopeError("malformed", "Store envelope is not an object");
	if (parsed.format !== ENVELOPE_FORMAT) {
		throw new EnvelopeError("malformed", "Store file is not a servicenow-mcp store envelope");
	}
	if (parsed.version !== 1 || parsed.alg !== "A256GCM") {
		// Written by a newer servicenow-mcp: never quarantine it.
		throw new EnvelopeError(
			"unsupported",
			`Store envelope version ${JSON.stringify(parsed.version)} / alg ${JSON.stringify(parsed.alg)} is not supported by this servicenow-mcp; upgrade it`
		);
	}
	if (!KEY_SOURCES.includes(parsed.keySource as KeySource)) {
		throw new EnvelopeError("malformed", "Store envelope has an unknown keySource");
	}
	if (typeof parsed.keyId !== "string" || !/^[0-9a-f]{16}$/.test(parsed.keyId)) {
		throw new EnvelopeError("malformed", "Store envelope has a malformed keyId");
	}
	for (const field of ["iv", "tag", "ciphertext"] as const) {
		if (!isB64(parsed[field])) {
			throw new EnvelopeError("malformed", `Store envelope has a malformed ${field}`);
		}
	}
	return {
		format: ENVELOPE_FORMAT,
		version: 1,
		alg: "A256GCM",
		keySource: parsed.keySource as KeySource,
		keyId: parsed.keyId,
		kdf: parseKdf(parsed.kdf ?? null),
		iv: parsed.iv as string,
		tag: parsed.tag as string,
		ciphertext: parsed.ciphertext as string,
		writtenAt: typeof parsed.writtenAt === "string" ? parsed.writtenAt : ""
	};
}

/** Decrypt an envelope; any authentication failure is a tamper error. */
export function decryptEnvelope(envelope: Envelope, key: Buffer): string {
	if (computeKeyId(key) !== envelope.keyId) {
		throw new EnvelopeError("tamper", "Store key does not match the envelope keyId");
	}
	const iv = Buffer.from(envelope.iv, "base64");
	const tag = Buffer.from(envelope.tag, "base64");
	if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
		throw new EnvelopeError("malformed", "Store envelope iv or tag has the wrong length");
	}
	try {
		const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
		decipher.setAAD(headerAad(envelope));
		decipher.setAuthTag(tag);
		return Buffer.concat([
			decipher.update(Buffer.from(envelope.ciphertext, "base64")),
			decipher.final()
		]).toString("utf8");
	} catch {
		throw new EnvelopeError("tamper", "Store envelope failed authentication");
	}
}

export function deriveScryptKey(
	passphrase: string,
	salt: Buffer,
	params: { N: number; r: number; p: number } = SCRYPT_PARAMS
): Promise<Buffer> {
	// scrypt needs 128 * N * r bytes; leave headroom above that.
	const options: ScryptOptions = {
		N: params.N,
		r: params.r,
		p: params.p,
		maxmem: 256 * params.N * params.r + 1024 * 1024
	};
	return new Promise((resolve, reject) => {
		scryptCallback(passphrase, salt, KEY_BYTES, options, (error, key) =>
			error ? reject(error) : resolve(key)
		);
	});
}

interface KeyFileDocument {
	version: 1;
	keys: Record<string, string>;
}

export interface KeyManagerOptions {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	/** Absolute path of store.key. */
	keyFile: string;
	loadKeychain?: KeychainLoader;
	/** Notified when a preferred key source fails and a fallback is used. */
	onWarning?: (message: string) => void;
}

const keychainAccount = (keyId: string) => `store-key-${keyId}`;

/** Whether the OS keychain may be used, per SNC_COMPANION_KEYCHAIN and platform. */
export function keychainEnabled(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform
): boolean {
	const flag = env.SNC_COMPANION_KEYCHAIN?.trim().toLowerCase();
	if (flag === "0" || flag === "false" || flag === "no" || flag === "off") return false;
	if (flag === "1" || flag === "true" || flag === "yes" || flag === "on") return true;
	// Linux keychains (keyutils fallback) can lose the key on reboot: opt-in only.
	return platform === "darwin" || platform === "win32";
}

/** Resolves, creates and discards store keys from the configured sources. */
export class KeyManager {
	private readonly env: NodeJS.ProcessEnv;
	private readonly platform: NodeJS.Platform;
	private readonly keyFile: string;
	private readonly loadKeychain: KeychainLoader;
	private readonly warn: (message: string) => void;
	private keychain: Promise<KeychainBackend | null> | undefined;

	constructor(options: KeyManagerOptions) {
		this.env = options.env ?? process.env;
		this.platform = options.platform ?? process.platform;
		this.keyFile = options.keyFile;
		this.loadKeychain = options.loadKeychain ?? loadNapiKeychain;
		this.warn = options.onWarning ?? (() => undefined);
	}

	private envKey(): Buffer | null {
		const raw = this.env.SNC_COMPANION_KEY?.trim();
		if (!raw) return null;
		const key = Buffer.from(raw, "base64");
		if (
			key.length !== KEY_BYTES ||
			key.toString("base64").replace(/=+$/, "") !== raw.replace(/=+$/, "")
		) {
			throw new KeyConfigError(
				"SNC_COMPANION_KEY must be the base64 encoding of exactly 32 bytes."
			);
		}
		return key;
	}

	private passphrase(): string | null {
		const value = this.env.SNC_COMPANION_PASSPHRASE;
		return value ? value : null;
	}

	private backend(): Promise<KeychainBackend | null> {
		if (!keychainEnabled(this.env, this.platform)) return Promise.resolve(null);
		this.keychain ??= this.loadKeychain().catch(() => null);
		return this.keychain;
	}

	/** The source a new key goes to, by precedence. */
	async preferredSource(): Promise<KeySource> {
		if (this.envKey()) return "env-key";
		if (this.passphrase()) return "env-passphrase";
		if (await this.backend()) return "keychain";
		return "file";
	}

	private async readKeyFile(): Promise<KeyFileDocument | null> {
		const raw = await readFileIfExists(this.keyFile);
		if (raw === null) return null;
		await enforceFileMode(this.keyFile);
		try {
			const parsed = JSON.parse(raw) as KeyFileDocument;
			if (
				parsed &&
				parsed.version === 1 &&
				parsed.keys &&
				typeof parsed.keys === "object" &&
				!Array.isArray(parsed.keys) &&
				Object.values(parsed.keys).every((v) => typeof v === "string")
			) {
				return { version: 1, keys: { ...parsed.keys } };
			}
		} catch {
			// fall through
		}
		throw new KeyUnavailableError(
			"error",
			`Key file ${this.keyFile} is malformed. It was left untouched; restore it from a backup or move it aside together with store.enc to start over.`
		);
	}

	private async writeKeyFile(document: KeyFileDocument): Promise<void> {
		if (Object.keys(document.keys).length === 0) {
			await removeIfExists(this.keyFile);
			return;
		}
		await atomicWrite(this.keyFile, JSON.stringify(document, null, 2));
	}

	/** Add a key to store.key: created with O_EXCL, never overwriting a malformed file. */
	private async saveFileKey(keyId: string, value: string): Promise<void> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const existing = await this.readKeyFile();
			if (existing === null) {
				const created = await writeFileExclusive(
					this.keyFile,
					JSON.stringify({ version: 1, keys: { [keyId]: value } }, null, 2)
				);
				if (created) return;
				continue; // someone created it meanwhile: merge into theirs
			}
			existing.keys[keyId] = value;
			await atomicWrite(this.keyFile, JSON.stringify(existing, null, 2));
			return;
		}
		throw new KeyUnavailableError("error", `Could not write the key file ${this.keyFile}`);
	}

	/** Why `source` cannot hold a key in this process, or null when it can. */
	private async sourceProblem(source: KeySource): Promise<string | null> {
		switch (source) {
			case "env-key":
				return this.envKey() ? null : "SNC_COMPANION_KEY is not set";
			case "env-passphrase":
				return this.passphrase() ? null : "SNC_COMPANION_PASSPHRASE is not set";
			case "keychain":
				if (!keychainEnabled(this.env, this.platform))
					return "the OS keychain is disabled here (SNC_COMPANION_KEYCHAIN, or Linux without SNC_COMPANION_KEYCHAIN=1)";
				return (await this.backend())
					? null
					: "the OS keychain module (@napi-rs/keyring) could not be loaded by this servicenow-mcp install";
			case "file":
				return null;
		}
	}

	/** The key an existing envelope was written with. Every failure is fatal. */
	async keyFor(header: EnvelopeHeader): Promise<StoreKey> {
		const { keySource, keyId } = header;
		const problem = await this.sourceProblem(keySource);
		if (problem) {
			throw new KeyUnavailableError(
				"unavailable",
				`The store's key is kept in ${keySource}, but ${problem}. Start the companion where that key is available; the store was not changed.`
			);
		}
		const checked = (key: Buffer, kdf: ScryptKdf | null): StoreKey => {
			if (computeKeyId(key) !== keyId) {
				throw new KeyUnavailableError(
					"mismatch",
					keySource === "env-passphrase"
						? "SNC_COMPANION_PASSPHRASE is not the passphrase this store was written with; the store was not changed."
						: `The configured ${keySource} key is not the key this store was written with; the store was not changed.`
				);
			}
			return { key, keyId, keySource, kdf };
		};
		switch (keySource) {
			case "env-key":
				return checked(this.envKey()!, null);
			case "env-passphrase": {
				if (!header.kdf)
					throw new EnvelopeError(
						"malformed",
						"Store envelope names env-passphrase but has no kdf"
					);
				const key = await deriveScryptKey(
					this.passphrase()!,
					Buffer.from(header.kdf.salt, "base64"),
					header.kdf
				);
				return checked(key, header.kdf);
			}
			case "keychain": {
				const backend = (await this.backend())!;
				let value: string | null;
				try {
					value = await backend.get(keychainAccount(keyId));
				} catch (error) {
					throw new KeyUnavailableError(
						"error",
						`The OS keychain could not be read (${(error as Error)?.message ?? error}); the store was not changed.`,
						{ cause: error }
					);
				}
				if (!value)
					throw new KeyUnavailableError(
						"missing",
						`The OS keychain has no entry ${keychainAccount(keyId)} (service "servicenow-mcp") for this store; the store was not changed.`
					);
				return checked(Buffer.from(value, "base64"), null);
			}
			case "file": {
				const document = await this.readKeyFile();
				const value = document?.keys[keyId];
				if (!value)
					throw new KeyUnavailableError(
						"missing",
						`${this.keyFile} has no key ${keyId} for this store; the store was not changed.`
					);
				return checked(Buffer.from(value, "base64"), null);
			}
		}
	}

	/**
	 * Create (and save, for keychain/file) a new key, in `target` when given
	 * (explicit rotate-key --to) or else the preferred source. An explicit
	 * target that is not usable here is a KeyConfigError, never a fallback.
	 */
	async createKey(target?: KeySource): Promise<StoreKey> {
		if (target) {
			const problem = await this.sourceProblem(target);
			if (problem) throw new KeyConfigError(`Cannot use ${target}: ${problem}.`);
		}
		const source = target ?? (await this.preferredSource());

		if (source === "env-key") {
			const envKey = this.envKey()!;
			return { key: envKey, keyId: computeKeyId(envKey), keySource: "env-key", kdf: null };
		}
		if (source === "env-passphrase") {
			const salt = randomBytes(16);
			const key = await deriveScryptKey(this.passphrase()!, salt);
			return {
				key,
				keyId: computeKeyId(key),
				keySource: "env-passphrase",
				kdf: { name: "scrypt", salt: salt.toString("base64"), ...SCRYPT_PARAMS }
			};
		}

		const key = randomBytes(KEY_BYTES);
		const keyId = computeKeyId(key);
		if (source === "keychain") {
			const backend = (await this.backend())!;
			try {
				await backend.set(keychainAccount(keyId), key.toString("base64"));
				return { key, keyId, keySource: "keychain", kdf: null };
			} catch (error) {
				if (target === "keychain") {
					throw new KeyConfigError(
						`The OS keychain write failed: ${(error as Error).message}`
					);
				}
				this.warn(
					`OS keychain write failed; using the key file instead (${(error as Error).message})`
				);
			}
		}
		await this.saveFileKey(keyId, key.toString("base64"));
		return { key, keyId, keySource: "file", kdf: null };
	}

	/** Forget a key that no envelope uses any more (best effort). */
	async discardKey(key: Pick<StoreKey, "keyId" | "keySource">): Promise<void> {
		if (key.keySource === "keychain") {
			const backend = await this.backend();
			await backend?.delete(keychainAccount(key.keyId)).catch(() => false);
		} else if (key.keySource === "file") {
			const document = await this.readKeyFile().catch(() => null);
			if (document && document.keys[key.keyId]) {
				delete document.keys[key.keyId];
				await this.writeKeyFile(document);
			}
		}
	}
}
