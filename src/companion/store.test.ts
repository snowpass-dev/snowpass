/**
 * Credential store semantics (ported from the original store/route contract
 * tests, instance lane) plus everything the encryption layer adds: refusal
 * when the key cannot be produced (the store is never touched), quarantine of
 * corrupt stores (never deleted), key lookup by keyId, explicit rotation and
 * persistence through ciphertext.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KeyManager, KeyUnavailableError, encryptDocument, parseEnvelope, decryptEnvelope } from "./crypto.js";
import { createMemoryKeychain } from "./keychain.js";
import { CredentialStore, StoreError } from "./store.js";
import { cleanupTempHomes, makeTempHome } from "../../tests/helpers/companionHarness.js";

afterEach(() => cleanupTempHomes());

const A = "https://acme.service-now.com";
const B = "https://beta.service-now.com";
const FIXED_ISO = "2026-09-25T00:00:00.000Z";

function ids(prefix = "gen") {
	let next = 0;
	return () => `${prefix}-${++next}`;
}

type KeyManagerInit = Omit<ConstructorParameters<typeof KeyManager>[0], "keyFile">;

async function open(
	options: {
		home?: ReturnType<typeof makeTempHome>;
		clock?: () => Date;
		generateId?: () => string;
		keys?: KeyManager;
		beforePersist?: () => void | Promise<void>;
	} = {}
) {
	const home = options.home ?? makeTempHome();
	const keys = options.keys ?? new KeyManager({ env: home.env, keyFile: home.paths.keyFile, loadKeychain: async () => null });
	const store = await CredentialStore.open({
		storeFile: home.paths.store,
		keys,
		now: options.clock ?? (() => new Date(FIXED_ISO)),
		generateId: options.generateId ?? ids(),
		beforePersist: options.beforePersist
	});
	return { store, home, keys };
}

async function expectStoreError(promise: Promise<unknown>, status: number, code: string) {
	const error = await promise.then(
		() => null,
		(e) => e
	);
	expect(error).toBeInstanceOf(StoreError);
	expect(error.httpStatus).toBe(status);
	expect(error.code).toBe(code);
	return error as StoreError;
}

/** Decrypt store.enc with the key file, for assertions about what is on disk. */
async function decryptOnDisk(home: ReturnType<typeof makeTempHome>, keys: KeyManager) {
	const envelope = parseEnvelope(readFileSync(home.paths.store, "utf8"));
	const key = await keys.keyFor(envelope);
	return JSON.parse(decryptEnvelope(envelope, key.key));
}

describe("credential store transitions", () => {
	it("starts empty and creates an encrypted, owner-only store file", async () => {
		const { store, home } = await open();
		expect(store.listInstances()).toEqual([]);
		expect(store.status()).toMatchObject({ keySource: "file", storeRecovered: false });
		expect(existsSync(home.paths.store)).toBe(true);
		if (process.platform !== "win32") expect(statSync(home.paths.store).mode & 0o777).toBe(0o600);
		expect(parseEnvelope(readFileSync(home.paths.store, "utf8")).alg).toBe("A256GCM");
	});

	it("mints a generation on first write and reads it back with secrets", async () => {
		const { store } = await open();
		const entry = await store.setInstance(A, { token: "t1", cookie: "c1", userName: "admin" });
		expect(entry).toMatchObject({ generationId: "gen-1", token: "t1", cookie: "c1", userName: "admin", lastVerification: null, lastCapturedAt: FIXED_ISO });
		expect(store.getInstance(A)).toEqual(entry);
		expect(store.getInstance(B)).toBeNull();
	});

	it("keeps the generation and evidence for an identical re-capture; only lastCapturedAt and a new userName move", async () => {
		let now = "2026-09-25T00:00:00.000Z";
		const { store } = await open({ clock: () => new Date(now) });
		await store.setInstance(A, { token: "same", cookie: "same" });
		await store.recordVerification(A, "gen-1", 200);
		now = "2026-09-25T00:05:00.000Z";
		const again = await store.setInstance(A, { token: "same", cookie: "same", userName: "admin" });
		expect(again.generationId).toBe("gen-1");
		expect(again.userName).toBe("admin");
		expect(again.lastCapturedAt).toBe(now);
		expect(again.lastVerification).toEqual({ result: "accepted", observedAt: "2026-09-25T00:00:00.000Z", statusCode: 200 });
		// A re-capture without a userName keeps the one already stored.
		expect((await store.setInstance(A, { token: "same", cookie: "same" })).userName).toBe("admin");
	});

	it("mints a new unverified generation when either secret changes (userName null unless supplied)", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "t1", cookie: "c1", userName: "admin" });
		await store.recordVerification(A, "gen-1", 200);
		const tokenChanged = await store.setInstance(A, { token: "t2", cookie: "c1" });
		expect(tokenChanged).toMatchObject({ generationId: "gen-2", lastVerification: null, userName: null });
		const cookieChanged = await store.setInstance(A, { token: "t2", cookie: "c2", userName: "bob" });
		expect(cookieChanged).toMatchObject({ generationId: "gen-3", lastVerification: null, userName: "bob" });
	});

	it("keeps lastCapturedAt strictly increasing when the clock stalls or steps back", async () => {
		let now = "2026-09-25T00:05:00.000Z";
		const { store } = await open({ clock: () => new Date(now) });
		const stamps: (string | null)[] = [];
		for (const at of ["2026-09-25T00:05:00.000Z", "2026-09-25T00:05:00.000Z", "2026-09-25T00:01:00.000Z"]) {
			now = at;
			stamps.push((await store.setInstance(A, { token: "same", cookie: null })).lastCapturedAt);
		}
		expect(stamps).toEqual(["2026-09-25T00:05:00.000Z", "2026-09-25T00:05:00.001Z", "2026-09-25T00:05:00.002Z"]);
	});

	it("records accepted evidence for any 2xx using the store clock, without changing lastCapturedAt", async () => {
		let now = FIXED_ISO;
		const { store } = await open({ clock: () => new Date(now) });
		await store.setInstance(A, { token: "t", cookie: "c" });
		now = "2026-09-25T00:09:00.000Z";
		const entry = await store.recordVerification(A, "gen-1", 204);
		expect(entry.lastVerification).toEqual({ result: "accepted", observedAt: now, statusCode: 204 });
		expect(entry.lastCapturedAt).toBe(FIXED_ISO);
	});

	it("turns a 401 into a tombstone: entry kept, secrets nulled, still listed", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "t", cookie: "c", userName: "admin" });
		const entry = await store.recordVerification(A, "gen-1", 401);
		expect(entry).toMatchObject({ generationId: "gen-1", token: null, cookie: null, lastVerification: { result: "rejected", statusCode: 401 } });
		expect(store.getInstance(A)).toMatchObject({ token: null, cookie: null });
		expect(store.listInstances()).toEqual([
			{ instanceUrl: A, credentialPresent: false, lastVerification: entry.lastVerification, lastCapturedAt: FIXED_ISO, userName: "admin" }
		]);
	});

	it("replaces a tombstone with a new unverified generation on the next capture", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "t", cookie: null });
		await store.recordVerification(A, "gen-1", 401);
		const replacement = await store.setInstance(A, { token: null, cookie: "fresh" });
		expect(replacement).toMatchObject({ generationId: "gen-2", token: null, cookie: "fresh", lastVerification: null });
	});

	it("answers 409 stale_generation for a superseded generation and changes nothing", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "old", cookie: null });
		await store.setInstance(A, { token: "new", cookie: "new" });
		for (const status of [204, 401]) {
			const error = await expectStoreError(store.recordVerification(A, "gen-1", status), 409, "stale_generation");
			expect(error.message).toContain("gen-1");
		}
		expect(store.getInstance(A)).toMatchObject({ generationId: "gen-2", token: "new", lastVerification: null });
	});

	it("refuses accepted evidence for a generation that is already a tombstone, leaving disk untouched", async () => {
		const { store, home } = await open();
		await store.setInstance(A, { token: "t", cookie: "c" });
		await store.recordVerification(A, "gen-1", 401);
		const before = readFileSync(home.paths.store, "utf8");
		await expectStoreError(store.recordVerification(A, "gen-1", 200), 409, "stale_generation");
		expect(readFileSync(home.paths.store, "utf8")).toBe(before);
	});

	it("records only 2xx and 401", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "t", cookie: null });
		for (const status of [199, 300, 403, 500]) {
			await expectStoreError(store.recordVerification(A, "gen-1", status), 400, "verification_status_invalid");
		}
		expect(store.getInstance(A)?.lastVerification).toBeNull();
	});

	it("answers not_found for verification of an origin it never held", async () => {
		const { store } = await open();
		await expectStoreError(store.recordVerification(A, "gen-x", 200), 404, "not_found");
	});

	it("deletes explicitly and idempotently", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "t", cookie: null });
		expect(await store.deleteInstance(A)).toBe(true);
		expect(await store.deleteInstance(A)).toBe(false);
		expect(store.getInstance(A)).toBeNull();
	});

	it("keeps instances isolated: evidence on one origin never touches another", async () => {
		const { store } = await open();
		await store.setInstance(A, { token: "a", cookie: null });
		await store.setInstance(B, { token: "b", cookie: null });
		await store.recordVerification(A, "gen-1", 401);
		expect(store.getInstance(B)).toMatchObject({ generationId: "gen-2", token: "b", lastVerification: null });
		expect(store.listInstances().map((i) => i.instanceUrl)).toEqual([A, B]);
	});

	it("serializes concurrent mutations so none is lost", async () => {
		const { store } = await open({ generateId: ids() });
		const origins = Array.from({ length: 20 }, (_, i) => `https://i${i}.service-now.com`);
		await Promise.all(origins.map((origin, i) => store.setInstance(origin, { token: `t${i}`, cookie: null })));
		expect(store.instanceCount).toBe(20);
		const reopened = await CredentialStore.open({
			storeFile: (store as unknown as { options: { storeFile: string } }).options.storeFile,
			keys: (store as unknown as { options: { keys: KeyManager } }).options.keys
		});
		expect(reopened.instanceCount).toBe(20);
	});
});

describe("persistence through encryption", () => {
	it("persists several instances, evidence and tombstones across a restart", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "token-alpha", cookie: "cookie-alpha", userName: "alice" });
		await first.store.recordVerification(A, "gen-1", 200);
		await first.store.setInstance(B, { token: null, cookie: "cb" });
		await first.store.recordVerification(B, "gen-2", 401);
		const raw = readFileSync(first.home.paths.store, "utf8");
		for (const visible of ["acme", "beta", "token-alpha", "cookie-alpha", "alice", "gen-1"]) expect(raw).not.toContain(visible);

		const second = await open({ home: first.home, keys: first.keys });
		expect(second.store.status().storeRecovered).toBe(false);
		expect(second.store.getInstance(A)).toMatchObject({ token: "token-alpha", cookie: "cookie-alpha", userName: "alice", lastVerification: { result: "accepted" } });
		expect(second.store.getInstance(B)).toMatchObject({ token: null, cookie: null, lastVerification: { result: "rejected" } });
		expect((await decryptOnDisk(first.home, first.keys)).schemaVersion).toBe(3);
	});

	it("replaces the store file atomically on every mutation (no temp files left)", async () => {
		const { store, home } = await open();
		await store.setInstance(A, { token: "t", cookie: null });
		await store.recordVerification(A, "gen-1", 200);
		await store.deleteInstance(A);
		expect(readdirSync(home.home).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});

	it("reports a failed write without damaging the previous store in memory or on disk", async () => {
		let fail = false;
		const { store, home } = await open({
			beforePersist: () => {
				if (fail) throw new Error("disk full");
			}
		});
		await store.setInstance(A, { token: "t", cookie: null });
		const before = readFileSync(home.paths.store, "utf8");
		fail = true;
		await expectStoreError(store.setInstance(A, { token: "other", cookie: null }), 500, "write_failed");
		await expectStoreError(store.recordVerification(A, "gen-1", 200), 500, "write_failed");
		await expectStoreError(store.deleteInstance(A), 500, "write_failed");
		expect(readFileSync(home.paths.store, "utf8")).toBe(before);
		expect(store.getInstance(A)).toMatchObject({ generationId: "gen-1", token: "t", lastVerification: null });
		fail = false;
		const next = await store.setInstance(A, { token: "other", cookie: null });
		expect(next.generationId).not.toBe("gen-1");
		expect(store.getInstance(A)).toMatchObject({ token: "other", lastVerification: null });
	});
});

describe("unreadable stores", () => {
	it("recovers a tampered store to store.enc.bad-<ts> and starts empty", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "t", cookie: null });
		const envelope = JSON.parse(readFileSync(first.home.paths.store, "utf8"));
		const bytes = Buffer.from(envelope.ciphertext, "base64");
		bytes[0] ^= 0xff;
		envelope.ciphertext = bytes.toString("base64");
		writeFileSync(first.home.paths.store, JSON.stringify(envelope));

		const second = await open({ home: first.home, keys: first.keys });
		expect(second.store.status()).toMatchObject({ storeRecovered: true });
		expect(second.store.listInstances()).toEqual([]);
		const bad = readdirSync(first.home.home).filter((n) => n.startsWith("store.enc.bad-"));
		expect(bad).toHaveLength(1);
		expect(readFileSync(path.join(first.home.home, bad[0]), "utf8")).toBe(JSON.stringify(envelope));
	});

	/** Every file in the home, by name, with its contents. */
	const snapshot = (home: ReturnType<typeof makeTempHome>) =>
		Object.fromEntries(readdirSync(home.home).map((n) => [n, readFileSync(path.join(home.home, n), "utf8")]));

	it("refuses to start, touching nothing, when the key is missing (deleted from the key file)", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "t", cookie: null });
		writeFileSync(first.home.paths.keyFile, JSON.stringify({ version: 1, keys: {} }));
		const before = snapshot(first.home);
		const error = await open({ home: first.home }).catch((e) => e);
		expect(error).toBeInstanceOf(KeyUnavailableError);
		expect(error.reason).toBe("missing");
		expect(snapshot(first.home)).toEqual(before);
	});

	it("refuses to start, touching nothing, when the configured env key is not the store's key", async () => {
		const home = makeTempHome();
		const env1 = { SNC_COMPANION_KEY: randomBytes(32).toString("base64") };
		const env2 = { SNC_COMPANION_KEY: randomBytes(32).toString("base64") };
		const first = await open({ home, keys: new KeyManager({ env: env1, keyFile: home.paths.keyFile }) });
		await first.store.setInstance(A, { token: "t", cookie: null });
		const before = snapshot(home);
		await expect(open({ home, keys: new KeyManager({ env: env2, keyFile: home.paths.keyFile }) })).rejects.toMatchObject({ reason: "mismatch" });
		expect(snapshot(home)).toEqual(before);
	});

	it("refuses to start, touching nothing, when the key source is unavailable here (keychain module missing, keychain off, passphrase unset or mistyped)", async () => {
		const keychain = createMemoryKeychain();
		const scenarios: { first: KeyManagerInit; second: KeyManagerInit; reason: string }[] = [
			{ first: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => keychain }, second: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => null }, reason: "unavailable" },
			{ first: { env: { SNC_COMPANION_KEYCHAIN: "1" }, loadKeychain: async () => keychain }, second: { env: { SNC_COMPANION_KEYCHAIN: "0" }, loadKeychain: async () => keychain }, reason: "unavailable" },
			{ first: { env: { SNC_COMPANION_PASSPHRASE: "correct horse", SNC_COMPANION_KEYCHAIN: "0" } }, second: { env: { SNC_COMPANION_KEYCHAIN: "0" } }, reason: "unavailable" },
			{ first: { env: { SNC_COMPANION_PASSPHRASE: "correct horse", SNC_COMPANION_KEYCHAIN: "0" } }, second: { env: { SNC_COMPANION_PASSPHRASE: "correct hors", SNC_COMPANION_KEYCHAIN: "0" } }, reason: "mismatch" }
		];
		for (const scenario of scenarios) {
			const home = makeTempHome();
			const first = await open({ home, keys: new KeyManager({ keyFile: home.paths.keyFile, ...scenario.first }) });
			await first.store.setInstance(A, { token: "t", cookie: "c" });
			const before = snapshot(home);
			const error = await open({ home, keys: new KeyManager({ keyFile: home.paths.keyFile, ...scenario.second }) }).catch((e) => e);
			expect(error).toBeInstanceOf(KeyUnavailableError);
			expect(error.reason).toBe(scenario.reason);
			expect(snapshot(home)).toEqual(before);
			expect(readdirSync(home.home).some((n) => n.includes(".bad-"))).toBe(false);
			// With the right key back, everything is still there.
			const again = await open({ home, keys: new KeyManager({ keyFile: home.paths.keyFile, ...scenario.first }) });
			expect(again.store.getInstance(A)).toMatchObject({ token: "t", cookie: "c" });
		}
	}, 30_000);

	it("refuses (unsupported) a store written by a newer envelope version and leaves it", async () => {
		const first = await open();
		const envelope = JSON.parse(readFileSync(first.home.paths.store, "utf8"));
		writeFileSync(first.home.paths.store, JSON.stringify({ ...envelope, version: 2 }));
		const before = snapshot(first.home);
		await expect(open({ home: first.home })).rejects.toMatchObject({ reason: "unsupported" });
		expect(snapshot(first.home)).toEqual(before);
	});

	it("never deletes quarantined files", async () => {
		const home = makeTempHome();
		let t = Date.parse("2026-01-01T00:00:00.000Z");
		const clock = () => new Date((t += 1000));
		for (let i = 0; i < 5; i++) {
			writeFileSync(home.paths.store, `garbage-${i}`);
			await open({ home, clock });
		}
		const bad = readdirSync(home.home).filter((n) => n.startsWith("store.enc.bad-")).sort();
		expect(bad).toHaveLength(5);
		expect(bad.map((n) => readFileSync(path.join(home.home, n), "utf8"))).toEqual([0, 1, 2, 3, 4].map((i) => `garbage-${i}`));
	});

	it("preserves a decryptable store with another schemaVersion and answers 503 unsupported_schema", async () => {
		const first = await open();
		const key = await first.keys.keyFor(parseEnvelope(readFileSync(first.home.paths.store, "utf8")));
		const future = JSON.stringify(encryptDocument(JSON.stringify({ schemaVersion: 4, instances: {} }), key, FIXED_ISO));
		writeFileSync(first.home.paths.store, future);

		const second = await open({ home: first.home, keys: first.keys });
		expect(second.store.status()).toMatchObject({ storeRecovered: false, unsupportedSchemaVersion: 4 });
		expect(() => second.store.listInstances()).toThrow(StoreError);
		const error = await expectStoreError(second.store.setInstance(A, { token: "t", cookie: null }), 503, "unsupported_schema");
		expect(error.storeSchemaVersion).toBe(4);
		expect(readFileSync(first.home.paths.store, "utf8")).toBe(future);
		// reset is the explicit way out.
		await second.store.clear();
		expect(second.store.listInstances()).toEqual([]);
	});

	it("refuses to start (and keeps the store) when the key source errors instead of lacking the key", async () => {
		const home = makeTempHome();
		const keychain = createMemoryKeychain();
		const keys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: home.paths.keyFile, loadKeychain: async () => keychain });
		const first = await open({ home, keys });
		expect(first.store.status().keySource).toBe("keychain");
		const before = readFileSync(home.paths.store, "utf8");
		keychain.get = async () => {
			throw new Error("locked");
		};
		const locked = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: home.paths.keyFile, loadKeychain: async () => keychain });
		await expect(open({ home, keys: locked })).rejects.toBeInstanceOf(KeyUnavailableError);
		expect(readFileSync(home.paths.store, "utf8")).toBe(before);
	});
});

describe("key rotation", () => {
	it("re-encrypts under a new keyId, deletes the old key, and reopens", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "t", cookie: null });
		const oldKeyId = first.store.status().keyId;
		const rotated = await first.store.rotateKey();
		expect(rotated.previousKeyId).toBe(oldKeyId);
		expect(rotated.keyId).not.toBe(oldKeyId);
		expect(parseEnvelope(readFileSync(first.home.paths.store, "utf8")).keyId).toBe(rotated.keyId);
		expect(Object.keys(JSON.parse(readFileSync(first.home.paths.keyFile, "utf8")).keys)).toEqual([rotated.keyId]);
		const second = await open({ home: first.home });
		expect(second.store.getInstance(A)).toMatchObject({ token: "t" });
	});

	it("survives a crash after the new key was saved but before the store was replaced", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "t", cookie: null });
		await first.keys.createKey(); // the crash: a second key exists, store still names the old one
		const second = await open({ home: first.home });
		expect(second.store.status().storeRecovered).toBe(false);
		expect(second.store.getInstance(A)).toMatchObject({ token: "t" });
	});

	it("never moves the key between sources on open; rotateKey(target) moves it explicitly", async () => {
		const first = await open();
		await first.store.setInstance(A, { token: "t", cookie: null });
		const keychain = createMemoryKeychain();
		const keys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: first.home.paths.keyFile, loadKeychain: async () => keychain });
		const second = await open({ home: first.home, keys });
		expect(second.store.status().keySource).toBe("file");
		expect(keychain.entries.size).toBe(0);

		const moved = await second.store.rotateKey("keychain");
		expect(moved.keySource).toBe("keychain");
		expect(keychain.entries.size).toBe(1);
		expect(existsSync(first.home.paths.keyFile)).toBe(false);
		const third = await open({ home: first.home, keys });
		expect(third.store.getInstance(A)).toMatchObject({ token: "t" });

		const back = await third.store.rotateKey("file");
		expect(back.keySource).toBe("file");
		expect(keychain.entries.size).toBe(0);
	});
});
