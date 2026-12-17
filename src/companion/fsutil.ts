/**
 * Owner-only file helpers: directories 0700, files 0600, atomic replacement
 * (temp file in the same directory, fsync, rename, then a directory fsync on
 * platforms that support it). chmod is a no-op on Windows.
 */
import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import * as path from "node:path";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

const isWindows = process.platform === "win32";

export async function ensureDir(dir: string): Promise<void> {
	await fsp.mkdir(dir, { recursive: true, mode: DIR_MODE });
	if (!isWindows) await fsp.chmod(dir, DIR_MODE).catch(() => undefined);
}

async function fsyncDir(dir: string): Promise<void> {
	if (isWindows) return;
	let handle: fsp.FileHandle | undefined;
	try {
		handle = await fsp.open(dir, "r");
		await handle.sync();
	} catch {
		// Some filesystems refuse a directory fsync; the rename already happened.
	} finally {
		await handle?.close().catch(() => undefined);
	}
}

/** Replace `file` with `data` so a reader never sees a partial write. */
export async function atomicWrite(
	file: string,
	data: string | Buffer,
	mode = FILE_MODE
): Promise<void> {
	const dir = path.dirname(file);
	await ensureDir(dir);
	const tmp = path.join(
		dir,
		`.${path.basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
	);
	let handle: fsp.FileHandle | undefined;
	try {
		handle = await fsp.open(tmp, "wx", mode);
		await handle.writeFile(data);
		await handle.sync();
		await handle.close();
		handle = undefined;
		if (!isWindows) await fsp.chmod(tmp, mode);
		await fsp.rename(tmp, file);
	} catch (error) {
		await handle?.close().catch(() => undefined);
		await fsp.unlink(tmp).catch(() => undefined);
		throw error;
	}
	await fsyncDir(dir);
}

/**
 * Create `file` with `data` only if it does not exist yet (O_EXCL), fsync'd.
 * Resolves false, touching nothing, when the file already exists.
 */
export async function writeFileExclusive(
	file: string,
	data: string | Buffer,
	mode = FILE_MODE
): Promise<boolean> {
	await ensureDir(path.dirname(file));
	let handle: fsp.FileHandle;
	try {
		handle = await fsp.open(file, "wx", mode);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	}
	try {
		await handle.writeFile(data);
		await handle.sync();
	} catch (error) {
		await handle.close().catch(() => undefined);
		await fsp.unlink(file).catch(() => undefined);
		throw error;
	}
	await handle.close();
	if (!isWindows) await fsp.chmod(file, mode).catch(() => undefined);
	await fsyncDir(path.dirname(file));
	return true;
}

/** The companion home is not safe to use (wrong owner, writable by others, not a directory). */
export class UnsafeHomeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UnsafeHomeError";
	}
}

/**
 * Create the companion home (0700) or check an existing one. On POSIX an
 * existing home must be a directory owned by this user with no group/other
 * write bit; otherwise anyone who can write to it could plant mcp.token or
 * swap store files, so this refuses instead of repairing. Read bits are
 * tightened to 0700.
 */
export async function ensureSafeHome(
	home: string,
	options: { platform?: NodeJS.Platform; uid?: number } = {}
): Promise<void> {
	const platform = options.platform ?? process.platform;
	await fsp.mkdir(home, { recursive: true, mode: DIR_MODE });
	if (platform === "win32") return;
	const uid = options.uid ?? process.getuid?.();
	const stat = await fsp.stat(home);
	if (!stat.isDirectory())
		throw new UnsafeHomeError(`Companion home ${home} is not a directory.`);
	if (uid !== undefined && stat.uid !== uid) {
		throw new UnsafeHomeError(
			`Companion home ${home} is owned by uid ${stat.uid}, not by you (uid ${uid}). Use a directory you own (SNC_COMPANION_HOME).`
		);
	}
	if ((stat.mode & 0o022) !== 0) {
		throw new UnsafeHomeError(
			`Companion home ${home} is writable by other users (mode ${(stat.mode & 0o777).toString(8)}). Run "chmod 700 ${home}" and start again.`
		);
	}
	if ((stat.mode & 0o777) !== DIR_MODE) await fsp.chmod(home, DIR_MODE).catch(() => undefined);
}

export async function readFileIfExists(file: string): Promise<string | null> {
	try {
		return await fsp.readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export async function removeIfExists(file: string): Promise<void> {
	await fsp.unlink(file).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
}

/** Tighten an existing file to owner-only (repairs lax permissions). */
export async function enforceFileMode(file: string, mode = FILE_MODE): Promise<void> {
	if (isWindows) return;
	try {
		const stat = await fsp.stat(file);
		if ((stat.mode & 0o777) !== mode) await fsp.chmod(file, mode);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}
