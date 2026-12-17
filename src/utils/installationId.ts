/**
 * Installation ID utility - generates and persists a per-installation UUID.
 *
 * Storage path:
 *   macOS/Linux: ~/.config/snowpass/installation-id
 *   Windows:     %APPDATA%\snowpass\installation-id
 *
 * On first call: generate UUID, persist to disk, return it.
 * On subsequent calls: read existing UUID from disk and return it.
 * On filesystem failure: return an ephemeral UUID and log a warning (does not throw).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { logger } from "./logger.js";
import { getErrorMessage } from "./error.js";

/**
 * Compute the directory used to store the installation ID.
 */
function getStorageDir(): string {
	if (process.platform === "win32") {
		const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
		return path.join(appData, "snowpass");
	}
	return path.join(os.homedir(), ".config", "snowpass");
}

/**
 * Get the installation ID, generating + persisting it on first run.
 * Never throws — returns an ephemeral UUID if filesystem ops fail.
 */
export function getInstallationId(): string {
	try {
		const storageDir = getStorageDir();
		const filePath = path.join(storageDir, "installation-id");

		if (fs.existsSync(filePath)) {
			const existing = fs.readFileSync(filePath, "utf8").trim();
			if (existing) {
				return existing;
			}
		}

		// First run (or empty file) — generate, persist, return
		const id = crypto.randomUUID();
		fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
		fs.writeFileSync(filePath, id, { encoding: "utf8", mode: 0o600 });
		return id;
	} catch (error) {
		const ephemeral = crypto.randomUUID();
		logger.warn(
			{ error: getErrorMessage(error) },
			"Failed to read/write installation ID, using ephemeral UUID"
		);
		return ephemeral;
	}
}
