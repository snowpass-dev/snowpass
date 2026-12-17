/**
 * Companion startup and shutdown: the one place that orders the steps.
 *
 *   1. the home is checked (owner-only, see ensureSafeHome)
 *   2. bind 127.0.0.1:<port> — the mutex between companions on one port;
 *      from here every route except GET /health answers 503 `starting`
 *      and /health reports state "starting"
 *   3. take the home lock (<home>/companion.lock) — the mutex between
 *      companions on different ports that share a home
 *   4. resolve the key and open the store (a key that cannot be produced is
 *      fatal: nothing is changed), then the auth state and mcp.token
 *   5. write endpoint.json; the companion is ready
 * Any failure after the bind releases the lock and closes the server before
 * rethrowing, so no half-started companion keeps the port.
 *
 * Shutdown runs in the reverse order, so a successor never opens the store
 * while this process can still change it:
 *   1. stop taking work: every route but /health answers 503 `starting` and
 *      /health reports "starting" (the port stays bound);
 *   2. let requests already being handled finish (bounded by
 *      SHUTDOWN_DRAIN_MS), then cut the connections that are left;
 *   3. flush the store and auth state, remove endpoint.json;
 *   4. release the home lock;
 *   5. close the listener — only now can a successor bind the port.
 *
 * The HTTP server: connection cap, header/request/idle timeouts, keep-alive.
 * Request handling lives in server.ts (createRequestHandler).
 */
import { createServer, type Server } from "node:http";
import type { Logger } from "pino";
import { AuthRegistry } from "./auth.js";
import type { ManagedBy } from "./constants.js";
import { KeyManager } from "./crypto.js";
import { atomicWrite, ensureSafeHome, removeIfExists } from "./fsutil.js";
import type { KeychainLoader } from "./keychain.js";
import {
	SHUTDOWN_DRAIN_MS,
	acquireHomeLock,
	clearStartupError,
	type HomeLock,
	type PortProbe
} from "./lock.js";
import type { CompanionPaths } from "./paths.js";
import {
	createRequestHandler,
	readEndpointFile,
	type CompanionRuntime,
	type EndpointInfo
} from "./server.js";

export { readEndpointFile, type EndpointInfo };
import { CredentialStore } from "./store.js";

/** HTTP server limits (local-only DoS hardening). */
export const SERVER_LIMITS = {
	maxConnections: 64,
	headersTimeoutMs: 10_000,
	requestTimeoutMs: 30_000,
	keepAliveTimeoutMs: 5_000,
	/** Idle socket timeout. */
	socketTimeoutMs: 60_000
} as const;

export interface CompanionServerOptions {
	/** Port to bind on 127.0.0.1; 0 picks an ephemeral port. */
	port: number;
	paths: CompanionPaths;
	version: string;
	managedBy: ManagedBy;
	/** Extra Host header names accepted besides 127.0.0.1 and localhost. */
	allowHosts?: string[];
	env?: NodeJS.ProcessEnv;
	logger?: Logger;
	keys?: KeyManager;
	loadKeychain?: KeychainLoader;
	now?: () => Date;
	generateId?: () => string;
	/** Test seam forwarded to the store. */
	beforePersist?: () => void | Promise<void>;
	/** Test seam: runs after the bind, before the lock and the store (the "starting" window). */
	afterBind?: (port: number) => void | Promise<void>;
	/** Test seams for the home lock. */
	lockProbe?: PortProbe;
	lockIsAlive?: (pid: number) => boolean;
	/** Write endpoint.json after startup (default true). */
	writeEndpoint?: boolean;
	/** Called after POST /companion/shutdown has closed the server. */
	onShutdown?: (options: { restart: boolean }) => void;
}

export interface CompanionHandle {
	port: number;
	url: string;
	store: CredentialStore;
	auth: AuthRegistry;
	/** Whether the last shutdown request asked for a restart (upgrade). */
	readonly restartRequested: boolean;
	/** Stop taking work, drain, flush state, remove endpoint.json, release the lock, free the port. */
	close(): Promise<void>;
	/** Resolves once the server has fully closed (by close() or shutdown). */
	closed: Promise<void>;
}

function listen(server: Server, port: number): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const onError = (error: Error) => {
			server.off("listening", onListening);
			reject(error);
		};
		const onListening = () => {
			server.off("error", onError);
			resolve();
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen({ port, host: "127.0.0.1", exclusive: true });
	});
}

function closeServer(server: Server): Promise<void> {
	return new Promise<void>((resolve) => {
		if (!server.listening) return resolve();
		const force = setTimeout(() => server.closeAllConnections(), 2_000);
		force.unref();
		server.close(() => {
			clearTimeout(force);
			resolve();
		});
		server.closeIdleConnections();
	});
}

/** Start the companion: bind, lock the home, open key/store/auth, write endpoint.json. */
export async function startCompanionServer(
	options: CompanionServerOptions
): Promise<CompanionHandle> {
	const env = options.env ?? process.env;
	const log = options.logger;
	const { paths } = options;
	const now = options.now ?? (() => new Date());
	await ensureSafeHome(paths.home);

	let handle: CompanionHandle | undefined;
	let restartRequested = false;
	let port = options.port;
	let runtime: CompanionRuntime | null = null;
	const handler = createRequestHandler({
		port: () => port,
		version: options.version,
		managedBy: options.managedBy,
		allowHosts: options.allowHosts,
		logger: log,
		now,
		runtime: () => runtime,
		requestShutdown(request?: { restart?: boolean }) {
			restartRequested = request?.restart === true;
			void handle?.close().then(() => options.onShutdown?.({ restart: restartRequested }));
		}
	});

	// Requests being handled, so a shutdown can let them finish.
	let inFlight = 0;
	let onIdle: (() => void) | undefined;
	const server: Server = createServer(
		{
			requestTimeout: SERVER_LIMITS.requestTimeoutMs,
			headersTimeout: SERVER_LIMITS.headersTimeoutMs
		},
		(req, res) => {
			inFlight++;
			res.once("close", () => {
				inFlight--;
				if (inFlight === 0) onIdle?.();
			});
			handler(req, res);
		}
	);
	const drain = (ms: number) =>
		new Promise<void>((resolve) => {
			if (inFlight === 0) return resolve();
			const timer = setTimeout(done, ms);
			function done() {
				clearTimeout(timer);
				onIdle = undefined;
				resolve();
			}
			onIdle = done;
		});
	server.maxConnections = SERVER_LIMITS.maxConnections;
	server.keepAliveTimeout = SERVER_LIMITS.keepAliveTimeoutMs;
	server.setTimeout(SERVER_LIMITS.socketTimeoutMs);

	// 2. Bind. A failure here touched nothing.
	await listen(server, options.port);
	const address = server.address();
	port = typeof address === "object" && address ? address.port : options.port;

	let lock: HomeLock | undefined;
	let store: CredentialStore;
	let auth: AuthRegistry;
	try {
		await options.afterBind?.(port);
		// 3. One companion per home.
		lock = await acquireHomeLock(paths.lock, {
			port,
			home: paths.home,
			now,
			probe: options.lockProbe,
			isAlive: options.lockIsAlive
		});
		// 4. Key, store, auth.
		const keys =
			options.keys ??
			new KeyManager({
				env,
				keyFile: paths.keyFile,
				loadKeychain: options.loadKeychain,
				onWarning: (message) => log?.warn(message)
			});
		store = await CredentialStore.open({
			storeFile: paths.store,
			keys,
			now: options.now,
			generateId: options.generateId,
			beforePersist: options.beforePersist,
			logger: {
				info: (m) => log?.info(m),
				warn: (m) => log?.warn(m),
				error: (m) => log?.error(m)
			}
		});
		auth = await AuthRegistry.open({
			mcpTokenFile: paths.mcpToken,
			store,
			env,
			now: options.now,
			legacyStateFile: paths.state,
			onEvict: (evicted) =>
				log?.warn(
					{ pairingId: evicted.id, extensionOrigin: evicted.extensionOrigin },
					"Pairing limit reached: removed the least recently seen pairing"
				)
		});

		// 5. Ready.
		if (options.writeEndpoint !== false) {
			const endpoint: EndpointInfo = {
				port,
				pid: process.pid,
				version: options.version,
				startedAt: now().toISOString(),
				managedBy: options.managedBy
			};
			await atomicWrite(paths.endpoint, JSON.stringify(endpoint, null, 2));
		}
		await clearStartupError(paths.startupError);
	} catch (error) {
		await lock?.release();
		server.closeAllConnections();
		await closeServer(server);
		throw error;
	}
	runtime = { store, auth };
	log?.info(
		{ port, managedBy: options.managedBy, keySource: store.status().keySource },
		"Companion listening"
	);

	let closing: Promise<void> | undefined;
	let resolveClosed!: () => void;
	const closed = new Promise<void>((resolve) => (resolveClosed = resolve));
	const heldLock = lock;
	handle = {
		port,
		url: `http://127.0.0.1:${port}`,
		store,
		auth,
		get restartRequested() {
			return restartRequested;
		},
		closed,
		close() {
			closing ??= (async () => {
				// 1. New requests get 503 starting; requests already running keep their runtime.
				runtime = null;
				// 2. Let them finish, then cut what is left (idle keep-alive sockets included).
				await drain(SHUTDOWN_DRAIN_MS);
				if (inFlight > 0) log?.warn({ inFlight }, "Stopping with requests still in flight");
				server.closeAllConnections();
				// 3. Persist.
				await auth.flush().catch(() => undefined);
				await store.flush().catch(() => undefined);
				if (options.writeEndpoint !== false) {
					const current = await readEndpointFile(paths.endpoint);
					if (current?.pid === process.pid && current.port === port) {
						await removeIfExists(paths.endpoint).catch(() => undefined);
					}
				}
				// 4. Release the home, 5. then the port.
				await heldLock.release();
				await closeServer(server);
				log?.info("Companion stopped");
				resolveClosed();
			})();
			return closing;
		}
	};
	return handle;
}
