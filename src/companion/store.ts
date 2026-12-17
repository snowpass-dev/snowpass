/**
 * The companion's credential store: the only writer of store.enc.
 *
 * The decrypted document lives in memory for the life of the process and is
 * never re-read per request. Every mutation runs through one promise queue:
 * it computes the next document from the current one, persists it (encrypt,
 * temp file, fsync, rename) and only then swaps it in, so a failed write
 * leaves both memory and disk at the previous state.
 *
 * Plaintext document (schemaVersion 3):
 *
 *   { "schemaVersion": 3,
 *     "instances": { "https://acme.service-now.com": {
 *        "generationId": "uuid", "token": "…"|null, "cookie": "…"|null,
 *        "userName": "…"|null, "lastVerification": null|{result,observedAt,statusCode},
 *        "lastCapturedAt": "ISO" } },
 *     "pairings": { "<pairingId>": {
 *        "label": "…"|null, "extensionOrigin": "chrome-extension://…",
 *        "authKey": "<b64url HMAC key, never the token>", "pairedAt": "ISO",
 *        "lastSeenAt": "ISO"|null } } }
 *
 * Pairings are owned by AuthRegistry (auth.ts) through listPairings() /
 * savePairings(); a malformed pairing is dropped on open, never fatal.
 *
 * Transitions (ported from the original credential store, instance lane):
 *   - capture: identical token + cookie keep the generation and its evidence
 *     (only lastCapturedAt and a supplied userName move); any change mints a
 *     new, unverified generation;
 *   - lastCapturedAt strictly increases per entry, whatever the clock does;
 *   - verification is a compare-and-swap on generationId (409 stale_generation);
 *     2xx records acceptance, 401 records rejection and nulls both secrets
 *     (a tombstone that is still an entry); accepted evidence for a tombstone
 *     is stale; any other status is 400 verification_status_invalid.
 *
 * Opening (the caller holds the home lock, so there is one writer):
 *   - no file                      → new key, empty document
 *   - the key cannot be produced (source not configured or not loadable
 *     here, no such key, wrong key/passphrase, source error), or a newer
 *     envelope version            → open() throws; the store is untouched
 *   - corrupt (the envelope does not parse, or the right key — keyId
 *     matches — fails to authenticate or yields invalid plaintext)
 *                                  → renamed to store.enc.bad-<ts> (never
 *                                    deleted), empty document, storeRecovered
 *   - decrypts but schemaVersion≠3 → preserved untouched; every credential
 *                                    operation answers 503 unsupported_schema
 * The key never moves between sources on open; only rotateKey(target) does.
 */
import { randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import * as path from "node:path";
import {
	EnvelopeError,
	KeyUnavailableError,
	decryptEnvelope,
	encryptDocument,
	parseEnvelope,
	type KeyManager,
	type KeySource,
	type StoreKey
} from "./crypto.js";
import { normalizeStoredPairing, type StoredPairing } from "./auth.js";
import { SCHEMA_VERSION } from "./constants.js";
import { atomicWrite, enforceFileMode, readFileIfExists } from "./fsutil.js";

export interface Verification {
	result: "accepted" | "rejected";
	observedAt: string;
	statusCode: number;
}

export interface InstanceEntry {
	generationId: string;
	token: string | null;
	cookie: string | null;
	userName: string | null;
	lastVerification: Verification | null;
	lastCapturedAt: string | null;
}

export interface StoreDocument {
	schemaVersion: typeof SCHEMA_VERSION;
	instances: Record<string, InstanceEntry>;
	/**
	 * Paired extensions by pairingId (auth.ts owns the record shape; only the
	 * auth key, never the token). Absent in documents written before pairings
	 * moved here; malformed records are dropped, never fatal.
	 */
	pairings: Record<string, StoredPairing>;
}

/** Safe bulk metadata: never secrets or generation IDs. */
export interface InstanceSummary {
	instanceUrl: string;
	credentialPresent: boolean;
	lastVerification: Verification | null;
	lastCapturedAt: string | null;
	userName: string | null;
}

export interface CaptureInput {
	token: string | null;
	cookie: string | null;
	userName?: string | null;
}

export class StoreError extends Error {
	readonly code: string;
	readonly httpStatus: number;
	readonly storeSchemaVersion?: unknown;

	constructor(code: string, message: string, httpStatus = 500, storeSchemaVersion?: unknown) {
		super(message);
		this.name = "StoreError";
		this.code = code;
		this.httpStatus = httpStatus;
		if (storeSchemaVersion !== undefined) this.storeSchemaVersion = storeSchemaVersion;
	}
}

export interface StoreLogger {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
}

export interface CredentialStoreOptions {
	storeFile: string;
	keys: KeyManager;
	now?: () => Date;
	generateId?: () => string;
	logger?: StoreLogger;
	/** Test seam: runs before every write; throwing simulates a failed write. */
	beforePersist?: () => void | Promise<void>;
}

export interface StoreStatus {
	keySource: KeySource;
	keyId: string;
	storeRecovered: boolean;
	recoveredReason: string | null;
	unsupportedSchemaVersion: unknown;
}

const VERIFICATION_RESULTS = ["accepted", "rejected"];
const silentLogger: StoreLogger = { info() {}, warn() {}, error() {} };

const isObject = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

export function isCanonicalTimestamp(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function canonicalOrigin(key: string): string | null {
	try {
		const parsed = new URL(key);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		return parsed.origin === key ? parsed.origin : null;
	} catch {
		return null;
	}
}

function isValidVerification(value: unknown): value is Verification {
	return (
		isObject(value) &&
		VERIFICATION_RESULTS.includes(value.result as string) &&
		typeof value.observedAt === "string" &&
		Number.isInteger(value.statusCode)
	);
}

export function isCredentialPresent(entry: Pick<InstanceEntry, "token" | "cookie">): boolean {
	return !!entry.token || !!entry.cookie;
}

class InvalidDocumentError extends Error {}
class UnsupportedSchemaError extends Error {
	constructor(readonly schemaVersion: unknown) {
		super(`Unsupported store schema version ${JSON.stringify(schemaVersion)}`);
	}
}

function normalizeEntry(origin: string, value: unknown): InstanceEntry {
	const fail = (detail: string) => new InvalidDocumentError(`entry for ${origin} ${detail}`);
	if (!isObject(value)) throw fail("is not an object");
	if (typeof value.generationId !== "string" || !value.generationId)
		throw fail("has no generationId");
	for (const field of ["token", "cookie", "userName"] as const) {
		const v = value[field];
		if (v !== undefined && v !== null && typeof v !== "string")
			throw fail(`has a non-string ${field}`);
	}
	const lastVerification = value.lastVerification ?? null;
	if (lastVerification !== null && !isValidVerification(lastVerification)) {
		throw fail("has malformed verification evidence");
	}
	const lastCapturedAt = value.lastCapturedAt ?? null;
	if (lastCapturedAt !== null && !isCanonicalTimestamp(lastCapturedAt)) {
		throw fail("has a malformed lastCapturedAt");
	}
	return {
		generationId: value.generationId,
		token: (value.token as string | null | undefined) ?? null,
		cookie: (value.cookie as string | null | undefined) ?? null,
		userName: (value.userName as string | null | undefined) ?? null,
		lastVerification: lastVerification as Verification | null,
		lastCapturedAt: lastCapturedAt as string | null
	};
}

/** Validate decrypted plaintext; throws InvalidDocumentError / UnsupportedSchemaError. */
export function parseStoreDocument(plaintext: string): StoreDocument {
	let parsed: unknown;
	try {
		parsed = JSON.parse(plaintext);
	} catch {
		throw new InvalidDocumentError("plaintext is not JSON");
	}
	if (!isObject(parsed)) throw new InvalidDocumentError("document root is not an object");
	if (parsed.schemaVersion === undefined || parsed.schemaVersion === null) {
		throw new InvalidDocumentError("document has no schemaVersion");
	}
	if (parsed.schemaVersion !== SCHEMA_VERSION)
		throw new UnsupportedSchemaError(parsed.schemaVersion);
	if (parsed.instances !== undefined && !isObject(parsed.instances)) {
		throw new InvalidDocumentError('"instances" is not an object');
	}
	const instances: Record<string, InstanceEntry> = {};
	for (const [origin, value] of Object.entries(
		(parsed.instances as Record<string, unknown>) ?? {}
	)) {
		if (canonicalOrigin(origin) === null)
			throw new InvalidDocumentError(`key ${origin} is not an origin`);
		instances[origin] = normalizeEntry(origin, value);
	}
	const pairings: Record<string, StoredPairing> = {};
	if (isObject(parsed.pairings)) {
		for (const [id, value] of Object.entries(parsed.pairings)) {
			const pairing = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? normalizeStoredPairing(value) : null;
			if (pairing) pairings[id] = pairing;
		}
	}
	return { schemaVersion: SCHEMA_VERSION, instances, pairings };
}

function emptyDocument(pairings: Record<string, StoredPairing> = {}): StoreDocument {
	return { schemaVersion: SCHEMA_VERSION, instances: {}, pairings: clonePairings(pairings) };
}

function clonePairings(pairings: Record<string, StoredPairing>): Record<string, StoredPairing> {
	const out: Record<string, StoredPairing> = {};
	for (const [id, pairing] of Object.entries(pairings)) out[id] = { ...pairing };
	return out;
}

function cloneDocument(document: StoreDocument): StoreDocument {
	const instances: Record<string, InstanceEntry> = {};
	for (const [origin, entry] of Object.entries(document.instances)) {
		instances[origin] = {
			...entry,
			lastVerification: entry.lastVerification ? { ...entry.lastVerification } : null
		};
	}
	return { schemaVersion: SCHEMA_VERSION, instances, pairings: clonePairings(document.pairings) };
}

function notFound(origin: string): StoreError {
	return new StoreError("not_found", `No credentials for instanceUrl="${origin}"`, 404);
}

/** File-name-safe, lexicographically sortable timestamp. */
function badStamp(date: Date): string {
	return date.toISOString().replace(/[:.]/g, "-");
}

export class CredentialStore {
	private document: StoreDocument | null;
	private key: StoreKey;
	private queue: Promise<unknown> = Promise.resolve();
	private readonly now: () => Date;
	private readonly generateId: () => string;
	private readonly logger: StoreLogger;
	private recovered: string | null;
	private unsupportedVersion: unknown;

	private constructor(
		private readonly options: CredentialStoreOptions,
		state: {
			document: StoreDocument | null;
			key: StoreKey;
			recovered: string | null;
			unsupported: unknown;
		}
	) {
		this.document = state.document;
		this.key = state.key;
		this.recovered = state.recovered;
		this.unsupportedVersion = state.unsupported;
		this.now = options.now ?? (() => new Date());
		this.generateId = options.generateId ?? (() => randomUUID());
		this.logger = options.logger ?? silentLogger;
	}

	/** Load (or create, or recover) the store. */
	static async open(options: CredentialStoreOptions): Promise<CredentialStore> {
		const logger = options.logger ?? silentLogger;
		const { storeFile, keys } = options;
		const raw = await readFileIfExists(storeFile);

		const fresh = async (recovered: string | null) => {
			const key = await keys.createKey();
			const store = new CredentialStore(options, {
				document: emptyDocument(),
				key,
				recovered,
				unsupported: undefined
			});
			await store.persist(emptyDocument());
			return store;
		};

		if (raw === null) return fresh(null);
		await enforceFileMode(storeFile);

		let reason: string;
		try {
			const envelope = parseEnvelope(raw);
			const key = await keys.keyFor(envelope);
			const plaintext = decryptEnvelope(envelope, key.key);
			let document: StoreDocument | null = null;
			let unsupported: unknown;
			try {
				document = parseStoreDocument(plaintext);
			} catch (error) {
				if (!(error instanceof UnsupportedSchemaError)) throw error;
				unsupported = error.schemaVersion;
				logger.warn(
					`Store ${storeFile} uses schema version ${JSON.stringify(unsupported)}; it was preserved untouched. Upgrade servicenow-mcp.`
				);
			}
			return new CredentialStore(options, {
				document,
				key,
				recovered: null,
				unsupported
			});
		} catch (error) {
			// The key cannot be produced, or a newer servicenow-mcp wrote this:
			// refuse to start and leave every file as it is.
			if (error instanceof KeyUnavailableError) throw error;
			if (error instanceof EnvelopeError && error.reason === "unsupported") throw error;
			if (!(error instanceof EnvelopeError) && !(error instanceof InvalidDocumentError)) {
				throw error;
			}
			reason = error.message;
		}

		const bad = await CredentialStore.quarantine(storeFile, options.now);
		logger.warn(
			`Store ${storeFile} could not be read (${reason}); moved to ${path.basename(bad)} and started empty.`
		);
		return fresh(reason);
	}

	/** Rename a corrupt store aside. Quarantined files are never deleted. */
	private static async quarantine(storeFile: string, now?: () => Date): Promise<string> {
		const target = `${storeFile}.bad-${badStamp(now ? now() : new Date())}`;
		let unique = target;
		for (
			let i = 1;
			await fsp.stat(unique).then(
				() => true,
				() => false
			);
			i++
		)
			unique = `${target}-${i}`;
		await fsp.rename(storeFile, unique);
		return unique;
	}

	status(): StoreStatus {
		return {
			keySource: this.key.keySource,
			keyId: this.key.keyId,
			storeRecovered: this.recovered !== null,
			recoveredReason: this.recovered,
			unsupportedSchemaVersion: this.unsupportedVersion
		};
	}

	private ready(): StoreDocument {
		if (!this.document) {
			throw new StoreError(
				"unsupported_schema",
				`Credential store at ${this.options.storeFile} uses schema version ${JSON.stringify(this.unsupportedVersion)}, which this companion does not support (supported: ${SCHEMA_VERSION}). Upgrade servicenow-mcp, or run "servicenow-mcp companion reset --yes" to start over.`,
				503,
				this.unsupportedVersion
			);
		}
		return this.document;
	}

	private timestamp(): string {
		const date = this.now();
		if (Number.isNaN(date.getTime())) {
			throw new StoreError("internal_error", "Injected clock returned an invalid time", 500);
		}
		return date.toISOString();
	}

	/** The clock, but always after the entry's previous capture stamp. */
	private captureTime(current: InstanceEntry | undefined): string {
		const clock = Date.parse(this.timestamp());
		const previous = current?.lastCapturedAt ? Date.parse(current.lastCapturedAt) : -Infinity;
		return new Date(Math.max(clock, previous + 1)).toISOString();
	}

	private async persist(document: StoreDocument, key: StoreKey = this.key): Promise<void> {
		let serialized: string;
		try {
			serialized = JSON.stringify(
				encryptDocument(JSON.stringify(document), key, this.timestamp()),
				null,
				2
			);
			await this.options.beforePersist?.();
			await atomicWrite(this.options.storeFile, serialized);
		} catch (error) {
			if (error instanceof StoreError) throw error;
			throw new StoreError(
				"write_failed",
				`Failed to persist the credential store: ${(error as Error).message}`,
				500
			);
		}
	}

	/** Serialize `task` behind every earlier mutation. */
	private enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private mutate<T>(change: (draft: StoreDocument) => T): Promise<T> {
		return this.enqueue(async () => {
			const draft = cloneDocument(this.ready());
			const result = change(draft);
			await this.persist(draft);
			this.document = draft;
			return result;
		});
	}

	/** Wait for every queued mutation. */
	async flush(): Promise<void> {
		await this.queue;
	}

	get instanceCount(): number {
		return this.document ? Object.keys(this.document.instances).length : 0;
	}

	listInstances(): InstanceSummary[] {
		const document = this.ready();
		return Object.keys(document.instances)
			.filter((key) => canonicalOrigin(key) !== null)
			.sort()
			.map((origin) => {
				const entry = document.instances[origin];
				return {
					instanceUrl: origin,
					credentialPresent: isCredentialPresent(entry),
					lastVerification: entry.lastVerification,
					lastCapturedAt: entry.lastCapturedAt,
					userName: entry.userName
				};
			});
	}

	getInstance(origin: string): InstanceEntry | null {
		const entry = this.ready().instances[origin];
		return entry ? { ...entry } : null;
	}

	setInstance(origin: string, capture: CaptureInput): Promise<InstanceEntry> {
		return this.mutate((draft) => {
			const current = draft.instances[origin];
			const token = capture.token ?? null;
			const cookie = capture.cookie ?? null;
			const userName = capture.userName ?? null;
			const capturedAt = this.captureTime(current);
			const entry: InstanceEntry =
				current && current.token === token && current.cookie === cookie
					? {
							...current,
							userName: userName ?? current.userName,
							lastCapturedAt: capturedAt
						}
					: {
							generationId: this.generateId(),
							token,
							cookie,
							userName,
							lastVerification: null,
							lastCapturedAt: capturedAt
						};
			draft.instances[origin] = entry;
			return { ...entry };
		});
	}

	recordVerification(
		origin: string,
		generationId: string,
		statusCode: number
	): Promise<InstanceEntry> {
		return this.mutate((draft) => {
			const current = draft.instances[origin];
			if (!current) throw notFound(origin);
			if (current.generationId !== generationId) {
				throw new StoreError(
					"stale_generation",
					`Generation ${generationId} is no longer current; no change was applied.`,
					409
				);
			}
			const accepted = Number.isInteger(statusCode) && statusCode >= 200 && statusCode <= 299;
			const rejected = statusCode === 401;
			if (!accepted && !rejected) {
				throw new StoreError(
					"verification_status_invalid",
					"Verification statusCode must be a 2xx status or 401.",
					400
				);
			}
			if (accepted && !isCredentialPresent(current)) {
				throw new StoreError(
					"stale_generation",
					`Generation ${generationId} was already rejected; no change was applied.`,
					409
				);
			}
			const entry: InstanceEntry = {
				...current,
				token: rejected ? null : current.token,
				cookie: rejected ? null : current.cookie,
				lastVerification: {
					result: rejected ? "rejected" : "accepted",
					observedAt: this.timestamp(),
					statusCode
				}
			};
			draft.instances[origin] = entry;
			return { ...entry };
		});
	}

	/** Explicit removal. Resolves whether an entry existed. */
	deleteInstance(origin: string): Promise<boolean> {
		return this.enqueue(async () => {
			const document = this.ready();
			if (!Object.prototype.hasOwnProperty.call(document.instances, origin)) return false;
			const draft = cloneDocument(document);
			delete draft.instances[origin];
			await this.persist(draft);
			this.document = draft;
			return true;
		});
	}

	/**
	 * Re-encrypt under a new key, in `target` when given (rotate-key --to)
	 * or else the preferred source: save the new key, write the re-encrypted
	 * store (temp + rename), then forget the old key. A crash between the
	 * steps leaves a store whose header still names a key that exists.
	 */
	rotateKey(
		target?: KeySource
	): Promise<{ previousKeyId: string; keyId: string; keySource: KeySource }> {
		return this.enqueue(async () => {
			const document = this.ready();
			const previous = this.key;
			const next = await this.options.keys.createKey(target);
			if (next.keyId === previous.keyId) {
				return {
					previousKeyId: previous.keyId,
					keyId: next.keyId,
					keySource: next.keySource
				};
			}
			await this.persist(document, next);
			this.key = next;
			await this.options.keys.discardKey(previous);
			return { previousKeyId: previous.keyId, keyId: next.keyId, keySource: next.keySource };
		});
	}

	/** Drop every entry (companion reset). Also clears an unsupported store. */
	clear(): Promise<void> {
		return this.enqueue(async () => {
			const draft = emptyDocument();
			await this.persist(draft);
			this.document = draft;
			this.unsupportedVersion = undefined;
			this.recovered = null;
		});
	}

	/** Paired extensions (auth keys only). Empty while the schema is unsupported. */
	listPairings(): Record<string, StoredPairing> {
		return this.document ? clonePairings(this.document.pairings) : {};
	}

	/** Replace every pairing in one encrypted write (auth.ts is the only caller). */
	savePairings(pairings: Record<string, StoredPairing>): Promise<void> {
		return this.mutate((draft) => {
			draft.pairings = clonePairings(pairings);
		});
	}
}
