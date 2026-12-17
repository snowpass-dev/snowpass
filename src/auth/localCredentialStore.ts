/**
 * Local credential store: in-memory secrets plus on-disk safe metadata.
 *
 * Security model: a captured session secret (cookie + g_ck token) is held in
 * process memory only and dies with the server. What persists on disk is safe
 * metadata — which origins were captured, when, and the latest verification
 * evidence — so `list_instances` stays useful across restarts. The durable
 * login itself lives in the capture browser's own profile directory, so a
 * restart re-derives a secret with a silent (headless) capture instead of
 * asking the user to log in again.
 *
 * Writes are atomic (rename-on-write) and tolerate a missing or corrupt file.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { logger } from "@utils/logger.js";
import {
	CredentialStoreMissingError,
	type CredentialVerification,
	type SecretCredentialEntry,
	type SecretEntryState,
	type StoredInstanceSummary
} from "./storeTypes.js";

interface InstanceMetadata {
	lastCapturedAt: string | null;
	lastVerification: CredentialVerification | null;
	/** Set when the last known generation was rejected and its secret cleared. */
	tombstone: boolean;
	/** Generation the metadata talks about; secrets are compared by this, never by value. */
	generationId: string | null;
}

interface MetadataFile {
	version: 1;
	instances: Record<string, InstanceMetadata>;
}

/** Secrets never touch disk: origin -> captured entry. */
const secrets: Map<string, SecretCredentialEntry> = new Map();

/** Lazily loaded on first use so tests can point SNOWPASS_STATE_DIR at a temp dir. */
let metadataCache: MetadataFile | null = null;
let metadataDirUsed: string | null = null;

/** Root state directory (profile + metadata). Override with SNOWPASS_STATE_DIR. */
export function stateDir(): string {
	return process.env.SNOWPASS_STATE_DIR || path.join(os.homedir(), ".snowpass");
}

function metadataPath(): string {
	return path.join(stateDir(), "instances.json");
}

function emptyMetadata(): MetadataFile {
	return { version: 1, instances: {} };
}

function loadMetadata(): MetadataFile {
	const dir = stateDir();
	if (metadataCache && metadataDirUsed === dir) return metadataCache;
	metadataDirUsed = dir;
	try {
		const raw = fs.readFileSync(metadataPath(), "utf8");
		const parsed = JSON.parse(raw) as MetadataFile;
		if (parsed && parsed.version === 1 && typeof parsed.instances === "object") {
			metadataCache = parsed;
			return parsed;
		}
	} catch {
		// missing or unreadable file — start fresh below
	}
	metadataCache = emptyMetadata();
	return metadataCache;
}

function saveMetadata(data: MetadataFile): void {
	metadataCache = data;
	metadataDirUsed = stateDir();
	try {
		fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
		const tmp = metadataPath() + ".tmp";
		fs.writeFileSync(tmp, JSON.stringify(data, null, "\t"), { mode: 0o600 });
		fs.renameSync(tmp, metadataPath());
	} catch (error) {
		// Metadata is a convenience view; failing to persist it must not fail
		// the action that produced it.
		logger.warn("Failed to persist credential metadata", {
			error: error instanceof Error ? error.message : String(error)
		});
	}
}

function metadataFor(data: MetadataFile, origin: string): InstanceMetadata {
	return (data.instances[origin] ??= {
		lastCapturedAt: null,
		lastVerification: null,
		tombstone: false,
		generationId: null
	});
}

/** What the store currently knows about one origin. */
export function entryState(origin: string): SecretEntryState {
	if (secrets.has(origin)) return "present";
	const meta = loadMetadata().instances[origin];
	if (meta?.tombstone) return "tombstone";
	return "missing";
}

/** The in-memory secret for one origin, or null. */
export function getSecret(origin: string): SecretCredentialEntry | null {
	return secrets.get(origin) ?? null;
}

/** Store a freshly captured secret and clear any tombstone for the origin. */
export function putSecret(entry: SecretCredentialEntry): void {
	secrets.set(entry.instanceUrl, entry);
	const data = loadMetadata();
	const meta = metadataFor(data, entry.instanceUrl);
	meta.lastCapturedAt = entry.capturedAt;
	meta.tombstone = false;
	meta.generationId = entry.generationId;
	saveMetadata(data);
}

/**
 * Replace the in-memory secret without touching metadata. For refreshes of
 * the same generation (cookie values the instance re-issued), which happen on
 * every response and must not rewrite the metadata file.
 */
export function replaceSecretInMemory(entry: SecretCredentialEntry): void {
	if (secrets.get(entry.instanceUrl)?.generationId !== entry.generationId) return;
	secrets.set(entry.instanceUrl, entry);
}

/** Drop the in-memory secret for one origin (metadata untouched). */
export function dropSecret(origin: string): void {
	secrets.delete(origin);
}

/** Forget everything in memory (tests). Metadata on disk is untouched. */
export function clearAllSecrets(): void {
	secrets.clear();
}

/** Reset the metadata cache so the next read hits disk (tests). */
export function resetMetadataCache(): void {
	metadataCache = null;
	metadataDirUsed = null;
}

/**
 * Record verification evidence for one generation.
 *
 * The write is conditional on the generation ID: evidence for a generation
 * the store has already superseded is ignored (`superseded`), so a credential
 * captured while a retry was in flight is never cleared by that retry's
 * verdict. A rejection for the current generation clears the secret and
 * leaves a tombstone — nothing is deleted, the refusal stays visible to
 * `list_instances`. Rejecting a generation the store no longer knows at all
 * throws CredentialStoreMissingError, which recovery treats as "nothing left
 * to reuse".
 */
export function recordVerification(
	origin: string,
	generationId: string,
	statusCode: number
): "recorded" | "superseded" {
	const accepted = statusCode >= 200 && statusCode < 300;
	const data = loadMetadata();
	const existing = data.instances[origin];
	const current = secrets.get(origin);

	const knownGeneration = current?.generationId ?? existing?.generationId ?? null;
	if (!accepted && knownGeneration === null) {
		throw new CredentialStoreMissingError(
			`No credential entry exists for "${origin}", so its rejection cannot be recorded.`
		);
	}
	if (knownGeneration !== null && knownGeneration !== generationId) {
		return "superseded";
	}

	const meta = metadataFor(data, origin);
	meta.lastVerification = {
		result: accepted ? "accepted" : "rejected",
		statusCode,
		at: new Date().toISOString()
	};
	if (!accepted) {
		secrets.delete(origin);
		meta.tombstone = true;
	}
	saveMetadata(data);
	return "recorded";
}

/** Clear a tombstone after a successful re-authentication is about to run. */
export function clearTombstone(origin: string): void {
	const data = loadMetadata();
	const meta = data.instances[origin];
	if (meta?.tombstone) {
		meta.tombstone = false;
		saveMetadata(data);
	}
}

/** Safe metadata for every origin the store has ever seen. */
export function listInstanceSummaries(): StoredInstanceSummary[] {
	const data = loadMetadata();
	const origins = new Set<string>([...Object.keys(data.instances), ...secrets.keys()]);
	return [...origins].sort().map((origin) => {
		const meta = data.instances[origin];
		return {
			instanceUrl: origin,
			credentialPresent: secrets.has(origin),
			lastCapturedAt: meta?.lastCapturedAt ?? null,
			lastVerification: meta?.lastVerification ?? null
		};
	});
}
