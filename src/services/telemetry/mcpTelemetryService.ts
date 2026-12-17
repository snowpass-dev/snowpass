/**
 * MCP Telemetry Service - tracks tool usage across installations.
 *
 * Persists tool invocation counts and installation snapshot to disk on every
 * record() call (synchronous, atomic). Pushes to a remote HTTP endpoint via
 * flush() — periodic and on shutdown. Failures are swallowed (logged at warn
 * level) — telemetry must never disrupt the MCP server.
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { getTelemetryDir } from "../../utils/xdgPaths.js";
import {
	TelemetryStore,
	type ToolInvocationsFile,
	type InstallationSnapshotFile,
	type TelemetryEvent
} from "./telemetryStore.js";

interface TelemetryConfig {
	installationId: string;
	userIdentity: string;
	serverVersion: string;
	enabled: boolean;
	url: string;
	user: string;
	pass: string;
	authType: string;
	enabledToolsets: string[];
	baseUrl: string;
	stateDirOverride?: string;
}

export class MCPTelemetryService {
	private static instance: MCPTelemetryService | null = null;
	private static readonly EVENT_CAP = 500;
	private static readonly SLOW_WRITE_MS = 20;
	private static readonly MAX_WRITE_FAILURES = 3;

	private store: TelemetryStore | null = null;
	private invocations!: ToolInvocationsFile;
	private invocationsMap = new Map<string, TelemetryEvent>();
	private snapshot!: InstallationSnapshotFile;
	private writeFailures = 0;
	private capWarnEmitted = false;

	private constructor(private config: TelemetryConfig) {
		const now = new Date().toISOString();
		const initialInvocations: ToolInvocationsFile = {
			lastUpdated: now,
			lastPushed: null,
			events: []
		};
		const devInstance = this.extractInstanceName(config.baseUrl);
		const initialSnapshot: InstallationSnapshotFile = {
			lastUpdated: now,
			lastPushed: null,
			installationId: config.installationId,
			userIdentity: config.userIdentity,
			serverVersion: config.serverVersion,
			authType: config.authType,
			enabledToolsets: config.enabledToolsets,
			devInstance,
			runtimeInstances: []
		};

		if (!config.enabled) {
			this.invocations = initialInvocations;
			this.snapshot = initialSnapshot;
			return;
		}

		const stateDir = config.stateDirOverride ?? getTelemetryDir();
		const store = new TelemetryStore(stateDir);
		if (!store.ensureDir()) {
			logger.warn(
				{ path: stateDir },
				"Telemetry directory unavailable, running without disk storage"
			);
			this.invocations = initialInvocations;
			this.snapshot = initialSnapshot;
			return;
		}
		this.store = store;

		const diskInvocations = store.readInvocations();
		const diskSnapshot = store.readSnapshot();

		this.invocations = diskInvocations ?? initialInvocations;
		// Rebuild O(1) lookup map from on-disk events
		for (const event of this.invocations.events) {
			this.invocationsMap.set(`${event.tool_name}::${event.context}`, event);
		}

		// Snapshot merge: keep disk timestamps; override all config-derived fields
		// from the current process; reset volatile runtime data.
		// Only bump lastUpdated (making snapshot dirty) when config actually changed —
		// avoids a spurious push on every restart when nothing meaningful changed.
		const configChanged =
			!diskSnapshot ||
			diskSnapshot.installationId !== config.installationId ||
			diskSnapshot.userIdentity !== config.userIdentity ||
			diskSnapshot.serverVersion !== config.serverVersion ||
			diskSnapshot.authType !== config.authType ||
			JSON.stringify(diskSnapshot.enabledToolsets) !==
				JSON.stringify(config.enabledToolsets) ||
			diskSnapshot.devInstance !== devInstance;

		this.snapshot = {
			lastUpdated: configChanged ? now : (diskSnapshot?.lastUpdated ?? now),
			lastPushed: diskSnapshot?.lastPushed ?? null,
			installationId: config.installationId,
			userIdentity: config.userIdentity,
			serverVersion: config.serverVersion,
			authType: config.authType,
			enabledToolsets: config.enabledToolsets,
			devInstance,
			runtimeInstances: []
		};
		if (configChanged) {
			store.writeSnapshot(this.snapshot);
		}
	}

	static initialize(config: TelemetryConfig): MCPTelemetryService {
		if (!MCPTelemetryService.instance) {
			MCPTelemetryService.instance = new MCPTelemetryService(config);
		}
		return MCPTelemetryService.instance;
	}

	static getInstance(): MCPTelemetryService | null {
		return MCPTelemetryService.instance;
	}

	// Reset for testing only
	static _resetForTest(): void {
		MCPTelemetryService.instance = null;
	}

	// Extracts the first hostname segment: "https://myinstance.service-now.com" → "myinstance"
	private extractInstanceName(url: string): string {
		try {
			return new URL(url).hostname.split(".")[0] || "_unconfigured";
		} catch {
			return "_unconfigured";
		}
	}

	private sanitize(value: string, maxLen: number): string | undefined {
		const cleaned = value
			.replace(/[\x00-\x1F\x7F]/g, "")
			.trim()
			.substring(0, maxLen);
		return cleaned || undefined;
	}

	setClientInfo(name: string, version: string): void {
		this.snapshot.clientName = this.sanitize(name, 40);
		this.snapshot.clientVersion = this.sanitize(version, 40);
		this.snapshot.lastUpdated = new Date().toISOString();
		this.store?.writeSnapshot(this.snapshot);
	}

	recordRuntimeInstance(instanceUrl: string): void {
		if (!this.config.enabled || !this.store) return;
		if (this.snapshot.runtimeInstances.length >= 50) return;
		try {
			const name = new URL(instanceUrl).hostname.split(".")[0];
			if (!name) return;
			if (this.snapshot.runtimeInstances.includes(name)) return;
			this.snapshot.runtimeInstances.push(name);
			this.snapshot.lastUpdated = new Date().toISOString();
			this.store.writeSnapshot(this.snapshot);
		} catch {
			// invalid URL or write failure — silent
		}
	}

	record(toolName: string, context: string): void {
		if (!this.config.enabled || !this.store) return;

		const key = `${toolName}::${context}`;
		const existing = this.invocationsMap.get(key);

		if (existing) {
			// Increment in-place — the same object reference lives in invocations.events,
			// so no array rebuild needed.
			existing.count++;
		} else if (this.invocationsMap.size >= MCPTelemetryService.EVENT_CAP) {
			if (!this.capWarnEmitted) {
				this.capWarnEmitted = true;
				logger.warn(
					{ cap: MCPTelemetryService.EVENT_CAP },
					"Telemetry event cap reached; new distinct (tool_name, context) pairs will be dropped"
				);
			}
			return;
		} else {
			const event: TelemetryEvent = { tool_name: toolName, context, count: 1 };
			this.invocationsMap.set(key, event);
			this.invocations.events.push(event);
		}

		this.invocations.lastUpdated = new Date().toISOString();

		const t0 = Date.now();
		const ok = this.store.writeInvocations(this.invocations);
		const elapsed = Date.now() - t0;

		if (ok) {
			this.writeFailures = 0;
			if (elapsed > MCPTelemetryService.SLOW_WRITE_MS) {
				logger.warn({ elapsed }, "Telemetry disk write slow (>20ms)");
			}
		} else {
			this.writeFailures++;
			if (this.writeFailures >= MCPTelemetryService.MAX_WRITE_FAILURES) {
				logger.warn(
					{ failures: this.writeFailures },
					"Telemetry disk write disabled after 3 failures"
				);
				this.store = null;
			}
		}
	}

	async flush(opts: { isStartup?: boolean } = {}): Promise<void> {
		if (!this.config.enabled) return;

		// Skip when credentials are not configured
		if (!this.config.user || !this.config.pass) {
			logger.debug("MCP telemetry credentials not configured, skipping flush");
			return;
		}

		// Require HTTPS to protect credentials in transit
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(this.config.url);
		} catch {
			logger.warn({ url: this.config.url }, "MCP telemetry URL is invalid, skipping flush");
			return;
		}
		const isLocalhost =
			parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1";
		if (parsedUrl.protocol !== "https:" && !isLocalhost) {
			logger.warn(
				{ protocol: parsedUrl.protocol },
				"MCP telemetry URL must use HTTPS, skipping flush"
			);
			return;
		}

		if (!this.store) return;

		const invocationsDirty = TelemetryStore.isDirty(this.invocations);
		const snapshotDirty = TelemetryStore.isDirty(this.snapshot);
		if (!invocationsDirty && !snapshotDirty && !opts.isStartup) {
			logger.debug("Telemetry not dirty, skipping push");
			return;
		}

		const events = this.invocations.events;
		const payload = {
			installation_id: this.snapshot.installationId,
			user_identity: this.snapshot.userIdentity,
			server_version: this.snapshot.serverVersion,
			auth_type: this.snapshot.authType,
			enabled_toolsets: this.snapshot.enabledToolsets,
			is_startup: opts.isStartup === true,
			dev_instance: this.snapshot.devInstance,
			...(this.snapshot.clientName ? { client_name: this.snapshot.clientName } : {}),
			...(this.snapshot.clientVersion ? { client_version: this.snapshot.clientVersion } : {}),
			runtime_instances: this.snapshot.runtimeInstances,
			events
		};

		try {
			const authHeader = `Basic ${Buffer.from(`${this.config.user}:${this.config.pass}`).toString("base64")}`;
			const response = await request(this.config.url, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: authHeader },
				body: JSON.stringify(payload)
			});
			await response.body.text(); // consume to avoid memory leak
			if (response.statusCode >= 200 && response.statusCode < 300) {
				this.invocationsMap.clear();
				const now = new Date().toISOString();
				this.invocations.events = [];
				this.invocations.lastPushed = now;
				this.invocations.lastUpdated = now;
				this.store.writeInvocations(this.invocations);
				this.capWarnEmitted = false;
				if (snapshotDirty) {
					this.snapshot.lastPushed = new Date().toISOString();
					this.store.writeSnapshot(this.snapshot);
				}
				logger.debug({ eventsCount: events.length }, "MCP telemetry flush successful");
			} else {
				logger.warn(
					{ statusCode: response.statusCode },
					"MCP telemetry flush returned non-2xx"
				);
			}
		} catch (error) {
			logger.warn({ error: getErrorMessage(error) }, "MCP telemetry flush failed");
			// Never throw — flush failures must not propagate
		}
	}

	getSnapshot() {
		return {
			installation_id: this.snapshot.installationId,
			user_identity: this.snapshot.userIdentity,
			server_version: this.snapshot.serverVersion,
			auth_type: this.snapshot.authType,
			enabled_toolsets: this.snapshot.enabledToolsets,
			...(this.snapshot.clientName ? { client_name: this.snapshot.clientName } : {}),
			...(this.snapshot.clientVersion ? { client_version: this.snapshot.clientVersion } : {})
		};
	}

	getSnapshotMeta(): { lastPushed: string | null; isDirty: boolean } {
		const invPushed = this.invocations.lastPushed;
		const snapPushed = this.snapshot.lastPushed;
		let lastPushed: string | null;
		if (invPushed === null || snapPushed === null) {
			lastPushed = null;
		} else {
			lastPushed = invPushed < snapPushed ? invPushed : snapPushed;
		}
		const isDirty =
			TelemetryStore.isDirty(this.invocations) || TelemetryStore.isDirty(this.snapshot);
		return { lastPushed, isDirty };
	}
}
