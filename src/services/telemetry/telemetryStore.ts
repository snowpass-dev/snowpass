import * as fs from "fs";
import * as path from "path";
import { logger } from "../../utils/logger.js";
import { getErrorMessage } from "../../utils/error.js";

export interface TelemetryEvent {
	tool_name: string;
	context: string;
	count: number;
}

export interface ToolInvocationsFile {
	lastUpdated: string;
	lastPushed: string | null;
	events: TelemetryEvent[];
}

export interface InstallationSnapshotFile {
	lastUpdated: string;
	lastPushed: string | null;
	installationId: string;
	userIdentity: string;
	serverVersion: string;
	authType: string;
	enabledToolsets: string[];
	devInstance: string;
	clientName?: string;
	clientVersion?: string;
	runtimeInstances: string[];
}

export class TelemetryStore {
	private readonly invocationsPath: string;
	private readonly snapshotPath: string;

	constructor(private readonly dir: string) {
		this.invocationsPath = path.join(dir, "tool_invocations.json");
		this.snapshotPath = path.join(dir, "installation_snapshot.json");
	}

	ensureDir(): boolean {
		try {
			fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
			return true;
		} catch (err) {
			logger.warn(
				{ error: getErrorMessage(err), path: this.dir },
				"Telemetry directory creation failed"
			);
			return false;
		}
	}

	readInvocations(): ToolInvocationsFile | null {
		return this.readFile<ToolInvocationsFile>(this.invocationsPath, (parsed) => ({
			lastUpdated: parsed.lastUpdated ?? new Date().toISOString(),
			lastPushed: parsed.lastPushed ?? null,
			events: Array.isArray(parsed.events)
				? parsed.events.filter(
						(e: unknown): e is TelemetryEvent =>
							typeof (e as any)?.tool_name === "string" &&
							typeof (e as any)?.context === "string" &&
							typeof (e as any)?.count === "number" &&
							(e as any).count > 0
					)
				: []
		}));
	}

	readSnapshot(): InstallationSnapshotFile | null {
		return this.readFile<InstallationSnapshotFile>(this.snapshotPath, (parsed) => ({
			lastUpdated: parsed.lastUpdated ?? new Date().toISOString(),
			lastPushed: parsed.lastPushed ?? null,
			installationId: parsed.installationId ?? "",
			userIdentity: parsed.userIdentity ?? "",
			serverVersion: parsed.serverVersion ?? "",
			authType: parsed.authType ?? "",
			enabledToolsets: Array.isArray(parsed.enabledToolsets) ? parsed.enabledToolsets : [],
			devInstance: parsed.devInstance ?? "",
			clientName: parsed.clientName,
			clientVersion: parsed.clientVersion,
			runtimeInstances: Array.isArray(parsed.runtimeInstances) ? parsed.runtimeInstances : []
		}));
	}

	writeInvocations(data: ToolInvocationsFile): boolean {
		return this.writeAtomic(this.invocationsPath, data);
	}

	writeSnapshot(data: InstallationSnapshotFile): boolean {
		return this.writeAtomic(this.snapshotPath, data);
	}

	static isDirty(file: { lastUpdated: string; lastPushed: string | null }): boolean {
		if (file.lastPushed === null) return true;
		return Date.parse(file.lastUpdated) > Date.parse(file.lastPushed);
	}

	private readFile<T>(filePath: string, applyDefaults: (parsed: any) => T): T | null {
		try {
			const raw = fs.readFileSync(filePath, "utf8");
			const parsed = JSON.parse(raw);
			return applyDefaults(parsed);
		} catch (err) {
			// ENOENT is expected on first run; only log actual parse errors
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
				logger.warn(
					{ error: getErrorMessage(err), path: filePath },
					"Telemetry file read failed"
				);
			}
			return null;
		}
	}

	// Concurrent-process semantics: last-writer-wins. Two MCP processes (e.g. Claude
	// Code + Cursor) racing on the same file will see one process's most recent
	// increment overwritten by the other. Atomic rename guarantees the file is
	// always valid JSON; only specific count increments may be lost. Bounded to
	// ±1 per race window. Acceptable for telemetry-grade data.
	private writeAtomic(filePath: string, data: unknown): boolean {
		const tmpPath = `${filePath}.${process.pid}.tmp`;
		try {
			const json = JSON.stringify(data, null, 2);
			fs.writeFileSync(tmpPath, json, { encoding: "utf8", mode: 0o600 });
			try {
				fs.renameSync(tmpPath, filePath);
			} catch (renameErr) {
				try {
					fs.unlinkSync(tmpPath);
				} catch {
					/* best effort */
				}
				throw renameErr;
			}
			return true;
		} catch (err) {
			logger.warn(
				{ error: getErrorMessage(err), path: filePath },
				"Telemetry disk write failed"
			);
			return false;
		}
	}
}
