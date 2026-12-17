import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
	EnvelopeError,
	KeyConfigError,
	KeyManager,
	KeyUnavailableError,
	SCRYPT_PARAMS,
	canonicalJson,
	computeKeyId,
	decryptEnvelope,
	deriveScryptKey,
	encryptDocument,
	headerAad,
	keychainEnabled,
	parseEnvelope,
	type StoreKey
} from "./crypto.js";
import { createMemoryKeychain } from "./keychain.js";
import { cleanupTempHomes, makeTempHome } from "../../tests/helpers/companionHarness.js";

afterEach(() => cleanupTempHomes());

function fileKey(): StoreKey {
	const key = randomBytes(32);
	return { key, keyId: computeKeyId(key), keySource: "file", kdf: null };
}

const PLAINTEXT = JSON.stringify({ schemaVersion: 3, instances: { "https://acme.service-now.com": { token: "s3cret" } } });

describe("envelope encryption", () => {
	it("round-trips the whole document and hides hostnames and secrets", () => {
		const key = fileKey();
		const envelope = encryptDocument(PLAINTEXT, key, "2026-12-16T00:00:00.000Z");
		const raw = JSON.stringify(envelope);
		expect(raw).not.toContain("acme");
		expect(raw).not.toContain("s3cret");
		expect(envelope).toMatchObject({
			format: "servicenow-mcp-store",
			version: 1,
			alg: "A256GCM",
			keySource: "file",
			keyId: key.keyId,
			kdf: null,
			writtenAt: "2026-12-16T00:00:00.000Z"
		});
		expect(decryptEnvelope(parseEnvelope(raw), key.key)).toBe(PLAINTEXT);
	});

	it("uses a fresh 12-byte IV for every write", () => {
		const key = fileKey();
		const a = encryptDocument(PLAINTEXT, key, "t");
		const b = encryptDocument(PLAINTEXT, key, "t");
		expect(Buffer.from(a.iv, "base64")).toHaveLength(12);
		expect(a.iv).not.toBe(b.iv);
		expect(a.ciphertext).not.toBe(b.ciphertext);
	});

	it("binds the header as AAD with canonical (sorted-key) JSON", () => {
		expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } })).toBe('{"a":{"c":[3,{"e":0,"f":1}],"d":2},"b":1}');
		const key = fileKey();
		const envelope = encryptDocument(PLAINTEXT, key, "t");
		expect(headerAad(envelope).toString()).toBe(
			canonicalJson({ format: envelope.format, version: 1, alg: "A256GCM", keySource: "file", keyId: key.keyId, kdf: null })
		);
	});

	it("fails authentication when the ciphertext, tag or header is tampered with", () => {
		const key = fileKey();
		const envelope = encryptDocument(PLAINTEXT, key, "t");
		const flip = (b64: string) => {
			const bytes = Buffer.from(b64, "base64");
			bytes[0] ^= 1;
			return bytes.toString("base64");
		};
		for (const tampered of [
			{ ...envelope, ciphertext: flip(envelope.ciphertext) },
			{ ...envelope, tag: flip(envelope.tag) },
			{ ...envelope, iv: flip(envelope.iv) },
			{ ...envelope, keySource: "keychain" as const }
		]) {
			expect(() => decryptEnvelope(tampered, key.key)).toThrow(EnvelopeError);
		}
	});

	it("refuses the wrong key before trying to decrypt", () => {
		const envelope = encryptDocument(PLAINTEXT, fileKey(), "t");
		expect(() => decryptEnvelope(envelope, randomBytes(32))).toThrow(/keyId/);
	});

	it("rejects malformed envelopes as malformed, not as tamper", () => {
		for (const raw of ["not json", "[]", '{"format":"other"}', JSON.stringify({ ...encryptDocument(PLAINTEXT, fileKey(), "t"), keyId: "XYZ" })]) {
			const error = (() => {
				try {
					parseEnvelope(raw);
				} catch (e) {
					return e as EnvelopeError;
				}
			})();
			expect(error).toBeInstanceOf(EnvelopeError);
			expect(error!.reason).toBe("malformed");
		}
	});

	it("derives keyId as the hex of HMAC-SHA256(key, 'keyid') truncated to 8 bytes", () => {
		const key = Buffer.alloc(32, 7);
		expect(computeKeyId(key)).toMatch(/^[0-9a-f]{16}$/);
		expect(computeKeyId(key)).toBe(computeKeyId(Buffer.alloc(32, 7)));
		expect(computeKeyId(key)).not.toBe(computeKeyId(Buffer.alloc(32, 8)));
	});
});

describe("KeyManager", () => {
	it("defaults to a 0600 key file holding keys by keyId when the keychain is off", async () => {
		const { paths, env } = makeTempHome();
		const keys = new KeyManager({ env, keyFile: paths.keyFile, loadKeychain: async () => createMemoryKeychain() });
		expect(await keys.preferredSource()).toBe("file");
		const key = await keys.createKey();
		expect(key.keySource).toBe("file");
		const document = JSON.parse(readFileSync(paths.keyFile, "utf8"));
		expect(Object.keys(document.keys)).toEqual([key.keyId]);
		if (process.platform !== "win32") expect(statSync(paths.keyFile).mode & 0o777).toBe(0o600);
		const header = encryptDocument(PLAINTEXT, key, "t");
		await expect(keys.keyFor(header)).resolves.toMatchObject({ keyId: key.keyId });
	});

	it("looks a key up by the envelope's keyId and reports a missing one", async () => {
		const { paths, env } = makeTempHome();
		const keys = new KeyManager({ env, keyFile: paths.keyFile });
		const first = await keys.createKey();
		const second = await keys.createKey();
		expect(first.keyId).not.toBe(second.keyId);
		await expect(keys.keyFor(encryptDocument("{}", first, "t"))).resolves.toMatchObject({ keyId: first.keyId });
		await expect(keys.keyFor(encryptDocument("{}", second, "t"))).resolves.toMatchObject({ keyId: second.keyId });
		await keys.discardKey(first);
		await expect(keys.keyFor(encryptDocument("{}", first, "t"))).rejects.toMatchObject({ reason: "missing" });
		await keys.discardKey(second);
		expect(existsSync(paths.keyFile)).toBe(false);
	});

	it("prefers SNC_COMPANION_KEY over everything and validates it", async () => {
		const { paths } = makeTempHome();
		const raw = randomBytes(32);
		const keys = new KeyManager({
			env: { SNC_COMPANION_KEY: raw.toString("base64"), SNC_COMPANION_PASSPHRASE: "ignored", SNC_COMPANION_KEYCHAIN: "1" },
			keyFile: paths.keyFile,
			loadKeychain: async () => createMemoryKeychain()
		});
		expect(await keys.preferredSource()).toBe("env-key");
		const key = await keys.createKey();
		expect(key).toMatchObject({ keySource: "env-key", keyId: computeKeyId(raw), kdf: null });
		expect(existsSync(paths.keyFile)).toBe(false);

		const bad = new KeyManager({ env: { SNC_COMPANION_KEY: Buffer.alloc(16).toString("base64") }, keyFile: paths.keyFile });
		await expect(bad.createKey()).rejects.toBeInstanceOf(KeyConfigError);
	});

	it("derives a passphrase key with scrypt N=2^17 r=8 p=1 and a salt kept in the header", async () => {
		const { paths } = makeTempHome();
		const keys = new KeyManager({ env: { SNC_COMPANION_PASSPHRASE: "correct horse" }, keyFile: paths.keyFile });
		const key = await keys.createKey();
		expect(key.keySource).toBe("env-passphrase");
		expect(key.kdf).toMatchObject({ name: "scrypt", ...SCRYPT_PARAMS });
		const envelope = encryptDocument(PLAINTEXT, key, "t");
		const reopened = await keys.keyFor(envelope);
		expect(decryptEnvelope(envelope, reopened.key)).toBe(PLAINTEXT);

		const wrong = new KeyManager({ env: { SNC_COMPANION_PASSPHRASE: "wrong horse" }, keyFile: paths.keyFile });
		await expect(wrong.keyFor(envelope)).rejects.toMatchObject({ reason: "mismatch" });
		expect(await deriveScryptKey("correct horse", Buffer.from(key.kdf!.salt, "base64"))).toEqual(key.key);
	}, 20_000);

	it("stores keychain keys under store-key-<keyId> and deletes them on discard", async () => {
		const { paths } = makeTempHome();
		const keychain = createMemoryKeychain();
		const keys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => keychain });
		const key = await keys.createKey();
		expect(key.keySource).toBe("keychain");
		expect([...keychain.entries.keys()]).toEqual([`store-key-${key.keyId}`]);
		expect(existsSync(paths.keyFile)).toBe(false);
		await expect(keys.keyFor(encryptDocument("{}", key, "t"))).resolves.toMatchObject({ keyId: key.keyId });
		await keys.discardKey(key);
		expect(keychain.entries.size).toBe(0);
	});

	it("falls back to the key file when the keychain module is missing or its write fails", async () => {
		const { paths } = makeTempHome();
		const missing = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => null });
		expect((await missing.createKey()).keySource).toBe("file");

		const warnings: string[] = [];
		const failing = createMemoryKeychain();
		failing.set = async () => {
			throw new Error("locked");
		};
		const keys = new KeyManager({
			env: { SNC_COMPANION_KEYCHAIN: "1" },
			keyFile: paths.keyFile,
			loadKeychain: async () => failing,
			onWarning: (m) => warnings.push(m)
		});
		expect((await keys.createKey()).keySource).toBe("file");
		expect(warnings.join()).toMatch(/keychain write failed/);
	});

	it("reports a keychain read error as 'error', so the store is not discarded", async () => {
		const { paths } = makeTempHome();
		const keychain = createMemoryKeychain();
		const keys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => keychain });
		const key = await keys.createKey();
		keychain.get = async () => {
			throw new Error("user denied");
		};
		const error = await keys.keyFor(encryptDocument("{}", key, "t")).catch((e) => e);
		expect(error).toBeInstanceOf(KeyUnavailableError);
		expect(error.reason).toBe("error");
	});

	it("uses the keychain by default on macOS and Windows only; SNC_COMPANION_KEYCHAIN overrides", () => {
		expect(keychainEnabled({}, "darwin")).toBe(true);
		expect(keychainEnabled({}, "win32")).toBe(true);
		expect(keychainEnabled({}, "linux")).toBe(false);
		expect(keychainEnabled({ SNC_COMPANION_KEYCHAIN: "1" }, "linux")).toBe(true);
		expect(keychainEnabled({ SNC_COMPANION_KEYCHAIN: "0" }, "darwin")).toBe(false);
	});

	it("never loads the keychain module when the keychain is disabled", async () => {
		const { paths } = makeTempHome();
		let loads = 0;
		const keys = new KeyManager({
			env: { SNC_COMPANION_KEYCHAIN: "0" },
			platform: "darwin",
			keyFile: paths.keyFile,
			loadKeychain: async () => {
				loads += 1;
				return createMemoryKeychain();
			}
		});
		await keys.createKey();
		expect(loads).toBe(0);
	});

	it("refuses (unavailable) when the envelope's key source is not configured or loadable here", async () => {
		const { paths } = makeTempHome();
		const keychain = createMemoryKeychain();
		const withKeychain = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => keychain });
		const keychainEnvelope = encryptDocument("{}", await withKeychain.createKey(), "t");
		const passphraseEnvelope = encryptDocument(
			"{}",
			await new KeyManager({ env: { SNC_COMPANION_PASSPHRASE: "p" }, keyFile: paths.keyFile }).createKey(),
			"t"
		);
		const envKeyEnvelope = encryptDocument(
			"{}",
			await new KeyManager({ env: { SNC_COMPANION_KEY: randomBytes(32).toString("base64") }, keyFile: paths.keyFile }).createKey(),
			"t"
		);
		const cases: [KeyManager, ReturnType<typeof encryptDocument>, RegExp][] = [
			[new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => null }), keychainEnvelope, /could not be loaded/],
			[new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "0" }, keyFile: paths.keyFile, loadKeychain: async () => keychain }), keychainEnvelope, /disabled/],
			[new KeyManager({ env: {}, keyFile: paths.keyFile }), passphraseEnvelope, /SNC_COMPANION_PASSPHRASE is not set/],
			[new KeyManager({ env: {}, keyFile: paths.keyFile }), envKeyEnvelope, /SNC_COMPANION_KEY is not set/]
		];
		for (const [keys, envelope, message] of cases) {
			const error = await keys.keyFor(envelope).catch((e) => e);
			expect(error).toBeInstanceOf(KeyUnavailableError);
			expect(error.reason).toBe("unavailable");
			expect(error.message).toMatch(message);
		}
	}, 20_000);

	it("never overwrites a malformed store.key, and creates a new one with O_EXCL", async () => {
		const { paths, env } = makeTempHome();
		writeFileSync(paths.keyFile, "{not json", { mode: 0o600 });
		const keys = new KeyManager({ env, keyFile: paths.keyFile });
		await expect(keys.createKey()).rejects.toMatchObject({ reason: "error" });
		expect(readFileSync(paths.keyFile, "utf8")).toBe("{not json");

		// Two managers creating the first key at once both end up in the file.
		const fresh = makeTempHome();
		const a = new KeyManager({ env: fresh.env, keyFile: fresh.paths.keyFile });
		const b = new KeyManager({ env: fresh.env, keyFile: fresh.paths.keyFile });
		const [ka, kb] = await Promise.all([a.createKey(), b.createKey()]);
		const saved = JSON.parse(readFileSync(fresh.paths.keyFile, "utf8"));
		expect(Object.keys(saved.keys).sort()).toEqual([ka.keyId, kb.keyId].sort());
	});

	it("creates a key in an explicit target source, or refuses when that source is unusable", async () => {
		const { paths } = makeTempHome();
		const keychain = createMemoryKeychain();
		const keys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => keychain });
		expect((await keys.createKey("file")).keySource).toBe("file");
		expect((await keys.createKey("keychain")).keySource).toBe("keychain");
		const noKeychain = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => null });
		await expect(noKeychain.createKey("keychain")).rejects.toBeInstanceOf(KeyConfigError);
		const failing = createMemoryKeychain();
		failing.set = async () => {
			throw new Error("denied");
		};
		const failingKeys = new KeyManager({ env: { SNC_COMPANION_KEYCHAIN: "1" }, keyFile: paths.keyFile, loadKeychain: async () => failing });
		await expect(failingKeys.createKey("keychain")).rejects.toBeInstanceOf(KeyConfigError);
	});
});

describe("envelope bounds", () => {
	it("rejects out-of-range scrypt parameters read from disk as malformed", () => {
		const base = { ...encryptDocument(PLAINTEXT, fileKey(), "t") };
		const salt = randomBytes(16).toString("base64");
		for (const kdf of [
			{ name: "scrypt", salt, N: 2 ** 24, r: 8, p: 1 },
			{ name: "scrypt", salt, N: 2 ** 17, r: 64, p: 1 },
			{ name: "scrypt", salt, N: 2 ** 17, r: 8, p: 16 },
			{ name: "scrypt", salt, N: 100_000, r: 8, p: 1 },
			{ name: "scrypt", salt: "AAAA", N: 2 ** 17, r: 8, p: 1 }
		]) {
			expect(() => parseEnvelope(JSON.stringify({ ...base, keySource: "env-passphrase", kdf }))).toThrow(/kdf/);
		}
		expect(parseEnvelope(JSON.stringify({ ...base, keySource: "env-passphrase", kdf: { name: "scrypt", salt, ...SCRYPT_PARAMS } })).kdf).toMatchObject(SCRYPT_PARAMS);
	});

	it("reports a newer envelope version as unsupported (never corruption)", () => {
		const raw = JSON.stringify({ ...encryptDocument(PLAINTEXT, fileKey(), "t"), version: 2 });
		const error = (() => {
			try {
				parseEnvelope(raw);
			} catch (e) {
				return e as EnvelopeError;
			}
		})();
		expect(error?.reason).toBe("unsupported");
	});
});
