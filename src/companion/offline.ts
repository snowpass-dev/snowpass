/**
 * `companion reset --yes` with no companion running. This is the way out
 * when the companion refuses to start because the store key cannot be
 * produced. It takes the home lock itself, so it refuses while a live
 * companion holds the home, and then deletes the encrypted store (which also
 * holds the pairings), its key (the key file, or the OS keychain entry the
 * envelope names) and any leftover plaintext state. mcp.token is kept so MCP
 * clients keep working, and store.enc.bad-* files are left for the user.
 */
import { promises as fsp } from "node:fs";
import { KeyManager, parseEnvelope } from "./crypto.js";
import { ensureSafeHome, readFileIfExists, removeIfExists } from "./fsutil.js";
import type { KeychainLoader } from "./keychain.js";
import { acquireHomeLock, type PortProbe } from "./lock.js";
import type { CompanionPaths } from "./paths.js";

export interface OfflineResetResult {
	/** Whether a store file existed and was deleted. */
	removedStore: boolean;
	/** Quarantined store.enc.bad-* files that were left in place. */
	keptBadFiles: string[];
}

export async function offlineReset(
	paths: CompanionPaths,
	options: {
		env?: NodeJS.ProcessEnv;
		loadKeychain?: KeychainLoader;
		probe?: PortProbe;
		isAlive?: (pid: number) => boolean;
	} = {}
): Promise<OfflineResetResult> {
	await ensureSafeHome(paths.home);
	// Port 0: this process listens nowhere, so any holder's port is probed.
	const lock = await acquireHomeLock(paths.lock, {
		port: 0,
		home: paths.home,
		probe: options.probe,
		isAlive: options.isAlive
	});
	try {
		const raw = await readFileIfExists(paths.store);
		if (raw !== null) {
			try {
				const envelope = parseEnvelope(raw);
				if (envelope.keySource === "keychain") {
					const keys = new KeyManager({
						env: options.env ?? process.env,
						keyFile: paths.keyFile,
						loadKeychain: options.loadKeychain
					});
					await keys.discardKey(envelope).catch(() => undefined);
				}
			} catch {
				// An unparsable store names no key to clean up.
			}
		}
		await removeIfExists(paths.store);
		await removeIfExists(paths.keyFile);
		await removeIfExists(paths.state);
		await removeIfExists(paths.startupError);
		await removeIfExists(paths.endpoint);
		const keptBadFiles = (await fsp.readdir(paths.home)).filter((n) =>
			n.startsWith("store.enc.bad-")
		);
		return { removedStore: raw !== null, keptBadFiles };
	} finally {
		await lock.release();
	}
}
