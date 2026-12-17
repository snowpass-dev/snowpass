/**
 * Optional OS keychain access through @napi-rs/keyring.
 *
 * The package is an optionalDependency and is only ever loaded lazily, on the
 * companion path. The specifier is not a literal so neither tsc nor a bundler
 * requires it to be installed; any load failure means "no keychain" and the
 * caller falls back to the key file.
 */
import { KEYCHAIN_SERVICE } from "./constants.js";

export interface KeychainBackend {
	get(account: string): Promise<string | null>;
	set(account: string, value: string): Promise<void>;
	delete(account: string): Promise<boolean>;
}

export type KeychainLoader = () => Promise<KeychainBackend | null>;

interface AsyncEntryLike {
	getPassword(): Promise<string | null>;
	setPassword(password: string): Promise<void>;
	deletePassword(): Promise<boolean>;
}

interface KeyringModule {
	AsyncEntry: new (service: string, account: string) => AsyncEntryLike;
}

const KEYRING_SPECIFIER = ["@napi-rs", "keyring"].join("/");

/** Load the real keychain backend, or null when the native module is unavailable. */
export const loadNapiKeychain: KeychainLoader = async () => {
	let mod: KeyringModule;
	try {
		mod = (await import(KEYRING_SPECIFIER)) as KeyringModule;
	} catch {
		return null;
	}
	if (typeof mod?.AsyncEntry !== "function") return null;
	const entry = (account: string) => new mod.AsyncEntry(KEYCHAIN_SERVICE, account);
	return {
		get: (account) => entry(account).getPassword(),
		set: (account, value) => entry(account).setPassword(value),
		delete: (account) => entry(account).deletePassword()
	};
};

/** An in-memory backend, for tests. */
export function createMemoryKeychain(): KeychainBackend & { entries: Map<string, string> } {
	const entries = new Map<string, string>();
	return {
		entries,
		async get(account) {
			return entries.get(account) ?? null;
		},
		async set(account, value) {
			entries.set(account, value);
		},
		async delete(account) {
			return entries.delete(account);
		}
	};
}
