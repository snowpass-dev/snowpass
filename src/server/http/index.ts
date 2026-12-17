/**
 * Streamable HTTP transport.
 *
 * Implements the MCP Streamable HTTP binding: a single endpoint that accepts
 * POST (client→server JSON-RPC), GET (server→client SSE stream) and DELETE
 * (session teardown), with `Mcp-Session-Id` correlating requests to a session.
 *
 * Each session owns its own `Server` instance and its own transport, which is
 * why server construction is injected here rather than imported.
 *
 * v2 of the SDK ships the Node binding as
 * `NodeStreamableHTTPServerTransport` from `@modelcontextprotocol/node` (a thin
 * wrapper over the Web-standard transport in `@modelcontextprotocol/server`),
 * so no Express/Hono peer dependency is required.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	createServer as createHttpServer,
	type IncomingMessage,
	type ServerResponse
} from "node:http";
import {
	hostHeaderValidation,
	NodeStreamableHTTPServerTransport
} from "@modelcontextprotocol/node";
import { isInitializeRequest, type Server } from "@modelcontextprotocol/server";
import { getErrorMessage } from "../../utils/error.js";
import { logger } from "../../utils/logger.js";
import { getStateDir } from "../../utils/xdgPaths.js";

/** 4 MiB — generous for table payloads, bounded so a single POST can't exhaust memory. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_SESSIONS = 100;
const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export const DEFAULT_HTTP_PORT = 3000;
/** Shortest bearer token accepted, from SNC_MCP_HTTP_AUTH_TOKEN or the token file. */
export const MIN_HTTP_TOKEN_LENGTH = 32;
export const DEFAULT_HTTP_HOST = "127.0.0.1";

interface Session {
	server: Server;
	transport: NodeStreamableHTTPServerTransport;
	cleanup: () => Promise<void>;
	touch: () => void;
	activePosts: number;
}

export interface HttpServerHandle {
	url: string;
	close: () => Promise<void>;
}

export interface HttpServerOptions {
	port?: number;
	host?: string;
	path?: string;
	maxSessions?: number;
	idleTimeoutMs?: number;
}

export type ServerFactory = () => Server;
export type ActiveServerSetter = (instance: Server) => void;

/** Parse the port/host from env, falling back to defaults when unset or invalid. */
export function resolveListenOptions(env: NodeJS.ProcessEnv = process.env): {
	port: number;
	host: string;
	path: string;
} {
	const raw = env.SNC_MCP_HTTP_PORT?.trim() ?? "";
	const rawPort = /^\d+$/.test(raw) ? Number(raw) : NaN;
	const port =
		Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : DEFAULT_HTTP_PORT;
	const host = env.SNC_MCP_HTTP_HOST?.trim() || DEFAULT_HTTP_HOST;
	const path = env.SNC_MCP_HTTP_PATH?.trim() || "/mcp";
	return { port, host, path: path.startsWith("/") ? path : `/${path}` };
}

function reply(
	res: ServerResponse,
	status: number,
	error: string,
	extra: Record<string, string> = {}
) {
	res.writeHead(status, { "content-type": "application/json", ...extra });
	res.end(JSON.stringify({ error }));
}

function hostname(host: string): string {
	return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function isLoopback(host: string): boolean {
	return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

/** Where the generated bearer token lives: `<state dir>/http.token`. */
export function httpTokenPath(): string {
	return join(getStateDir("servicenow-mcp"), "http.token");
}

/** A usable bearer token: printable ASCII without spaces, at least MIN_HTTP_TOKEN_LENGTH long. */
function checkToken(token: string, source: string): string {
	if (token.length < MIN_HTTP_TOKEN_LENGTH) {
		throw new Error(`${source} must be at least ${MIN_HTTP_TOKEN_LENGTH} characters long`);
	}
	if (!/^[\x21-\x7e]+$/.test(token)) {
		throw new Error(`${source} must contain only printable ASCII characters without spaces`);
	}
	return token;
}

export interface HttpAuthToken {
	token: string;
	/** The token file, when the token came from (or was written to) it. */
	file?: string;
	created?: boolean;
}

/**
 * The bearer token every request must present. SNC_MCP_HTTP_AUTH_TOKEN wins.
 * Without it a loopback listener uses `<state dir>/http.token`: created once
 * (O_EXCL, mode 0600, 32 random bytes) and reused on every later start. A
 * non-loopback listener never generates one, because nobody on the other side
 * could read a file created on this host (for example inside a container).
 */
export async function resolveHttpAuthToken(host: string): Promise<HttpAuthToken> {
	const fromEnv = process.env.SNC_MCP_HTTP_AUTH_TOKEN?.trim();
	if (fromEnv) return { token: checkToken(fromEnv, "SNC_MCP_HTTP_AUTH_TOKEN") };
	if (!isLoopback(host)) {
		throw new Error(
			"Non-loopback HTTP binding requires SNC_MCP_HTTP_AUTH_TOKEN; prefer an authenticating reverse proxy over loopback"
		);
	}
	const file = httpTokenPath();
	await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
	const generated = `snmcp_http_${randomBytes(32).toString("base64url")}`;
	try {
		await writeFile(file, `${generated}\n`, { flag: "wx", mode: 0o600 });
		return { token: generated, file, created: true };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	if (process.platform !== "win32" && ((await stat(file)).mode & 0o077) !== 0) {
		await chmod(file, 0o600);
	}
	// A concurrent first start may have created the file but not written it yet.
	let token = "";
	for (let attempt = 0; attempt < 20; attempt++) {
		token = (await readFile(file, "utf8")).trim();
		if (token) break;
		await new Promise<void>((resolve) => setTimeout(resolve, 25));
	}
	return {
		token: checkToken(token, `The token in ${file} (delete the file to generate a new one)`),
		file,
		created: false
	};
}

/** Read and JSON-parse a request body, enforcing MAX_BODY_BYTES. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	const text = await new Promise<string>((resolve, reject) => {
		const cleanup = () => {
			req.off("data", onData);
			req.off("end", onEnd);
			req.off("error", onError);
			req.off("aborted", onAborted);
		};
		const onError = (error: Error) => {
			cleanup();
			reject(error);
		};
		const onAborted = () => onError(new Error("Request aborted"));
		const onData = (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				cleanup();
				req.resume();
				reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
				return;
			}
			chunks.push(chunk);
		};
		const onEnd = () => {
			cleanup();
			resolve(Buffer.concat(chunks).toString("utf8"));
		};
		req.on("data", onData);
		req.once("end", onEnd);
		req.once("error", onError);
		req.once("aborted", onAborted);
	});
	return JSON.parse(text);
}

/**
 * Start the Streamable HTTP server.
 *
 * Resolves once the listener is bound (so callers can log the resolved port
 * when binding to port 0); it does not block on the server staying up.
 */
export async function startHttpServer(
	createMcpServer: ServerFactory,
	setActiveServer: ActiveServerSetter,
	options: HttpServerOptions = {}
): Promise<HttpServerHandle> {
	const defaults = resolveListenOptions();
	const port = options.port ?? defaults.port;
	const host = options.host ?? defaults.host;
	const path = options.path ?? defaults.path;
	const maxSessions = options.maxSessions ?? MAX_SESSIONS;
	const idleTimeoutMs = options.idleTimeoutMs ?? SESSION_IDLE_TIMEOUT_MS;
	if (
		!Number.isInteger(maxSessions) ||
		maxSessions < 1 ||
		!Number.isInteger(idleTimeoutMs) ||
		idleTimeoutMs < 1 ||
		idleTimeoutMs > 2147483647
	) {
		throw new Error("HTTP session limits must be positive integers within timer bounds");
	}
	if (
		!path.startsWith("/") ||
		path.startsWith("//") ||
		path.includes("?") ||
		path.includes("#") ||
		path === "/healthz"
	) {
		throw new Error(
			"SNC_MCP_HTTP_PATH must be a non-healthz absolute path without query or fragment"
		);
	}
	// Every request (including /healthz) needs the bearer token; there is no
	// unauthenticated mode, loopback included: any local process or user could
	// otherwise drive the tools with the browser sessions the companion holds.
	const auth = await resolveHttpAuthToken(host);
	const expectedAuth = Buffer.from(`Bearer ${auth.token}`);
	const sessions = new Map<string, Session>();
	const allSessions = new Set<Session>();
	let closing = false;
	let closePromise: Promise<void> | undefined;

	const httpServer = createHttpServer(async (req, res) => {
		let session: Session | undefined;
		let created = false;
		try {
			if (closing) {
				reply(res, 503, "Server shutting down", { connection: "close" });
				return;
			}
			const localHost = req.socket.localAddress?.replace(/^::ffff:/, "") ?? host;
			const names = new Set([hostname(localHost)]);
			if (host !== "0.0.0.0" && host !== "::" && host !== "[::]") names.add(hostname(host));
			if (isLoopback(localHost) || isLoopback(host)) {
				for (const name of ["localhost", "127.0.0.1", "[::1]"]) names.add(name);
			}
			if (!hostHeaderValidation([...names])(req, res)) return;
			const allowedHosts = [...names].map((name) => `${name}:${req.socket.localPort}`);
			if (req.socket.localPort === 80) allowedHosts.push(...names);
			const allowedOrigins = allowedHosts.map((name) => `http://${name}`);
			if (!allowedHosts.includes(req.headers.host ?? "")) {
				reply(res, 403, "Invalid Host header", { connection: "close" });
				return;
			}
			const origin = req.headers.origin;
			if (origin !== undefined && !allowedOrigins.includes(origin)) {
				reply(res, 403, "Invalid Origin header", { connection: "close" });
				return;
			}
			const presented = Buffer.from(req.headers.authorization ?? "");
			if (
				presented.length !== expectedAuth.length ||
				!timingSafeEqual(presented, expectedAuth)
			) {
				reply(res, 401, "Unauthorized", {
					"www-authenticate": "Bearer",
					connection: "close"
				});
				return;
			}
			if (!req.url?.startsWith("/") || req.url.startsWith("//")) {
				reply(res, 400, "Invalid request target", { connection: "close" });
				return;
			}
			const url = new URL(req.url, "http://localhost");

			// Minimal liveness endpoint so the process can be probed without speaking MCP.
			if (url.pathname === "/healthz") {
				if (req.method !== "GET") {
					reply(res, 405, "Method Not Allowed", { allow: "GET" });
					return;
				}
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ status: "ok", sessions: sessions.size }));
				return;
			}

			if (url.pathname !== path) {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Not Found", path: url.pathname, mcp: path }));
				return;
			}

			// The SDK owns DNS-rebinding protection for this transport; only the
			// documented methods reach it.
			if (req.method !== "POST" && req.method !== "GET" && req.method !== "DELETE") {
				reply(res, 405, "Method Not Allowed", { allow: "GET, POST, DELETE" });
				return;
			}
			const sessionId = req.headers["mcp-session-id"];
			if (Array.isArray(sessionId)) {
				reply(res, 400, "Invalid Mcp-Session-Id");
				return;
			}
			if (sessionId !== undefined) {
				session = sessions.get(sessionId);
				if (!session) {
					// Unknown/expired session: per spec the client must re-initialize.
					reply(
						res,
						404,
						"Session not found. Send a fresh initialize request without Mcp-Session-Id."
					);
					return;
				}
				session.touch();
				if (req.method === "POST") session.activePosts++;
			}

			let body: unknown;
			if (req.method === "POST") {
				if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers["content-type"] ?? "")) {
					reply(res, 415, "Content-Type must be application/json", {
						connection: "close"
					});
					return;
				}
				const accept = req.headers.accept ?? "";
				if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
					reply(res, 406, "Client must accept application/json and text/event-stream", {
						connection: "close"
					});
					return;
				}
				if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
					req.resume();
					reply(res, 413, "Request body too large");
					return;
				}
				try {
					body = await readJsonBody(req);
				} catch (error) {
					const status =
						error instanceof Error && "statusCode" in error && error.statusCode === 413
							? 413
							: 400;
					reply(
						res,
						status,
						status === 413 ? "Request body too large" : "Invalid JSON",
						status === 413 ? {} : { connection: "close" }
					);
					return;
				}
			}

			if (session) {
				await session.transport.handleRequest(req, res, body);
				return;
			}

			// No session id: only an initialize request may start one.
			if (
				req.method !== "POST" ||
				!isInitializeRequest(body) ||
				!body ||
				typeof body !== "object" ||
				!("jsonrpc" in body) ||
				body.jsonrpc !== "2.0" ||
				!("id" in body) ||
				(typeof body.id !== "string" && typeof body.id !== "number")
			) {
				reply(res, 400, "Missing Mcp-Session-Id. Send a valid initialize request first.");
				return;
			}
			if (closing || allSessions.size >= maxSessions) {
				reply(res, 503, closing ? "Server shutting down" : "Session capacity reached", {
					"retry-after": "1"
				});
				return;
			}

			const mcpServer = createMcpServer();
			let cleanupPromise: Promise<void> | undefined;
			let idleTimer: NodeJS.Timeout | undefined;
			const transport = new NodeStreamableHTTPServerTransport({
				sessionIdGenerator: () => randomUUID(),
				enableDnsRebindingProtection: true,
				allowedHosts,
				allowedOrigins,
				onsessioninitialized: (id: string) => {
					if (closing || cleanupPromise) throw new Error("HTTP server shutting down");
					sessions.set(id, owned);
					// Keep the shutdown reference pointed at the live session.
					setActiveServer(mcpServer);
					logger.info({ sessionId: id }, "MCP HTTP session initialized");
				},
				onsessionclosed: (id: string) => {
					logger.info({ sessionId: id }, "MCP HTTP session closed");
					void owned.cleanup();
				}
			});
			const owned: Session = {
				server: mcpServer,
				transport,
				activePosts: 1,
				touch: () => {
					if (idleTimer) clearTimeout(idleTimer);
					if (cleanupPromise) return;
					idleTimer = setTimeout(() => {
						if (owned.activePosts > 0) owned.touch();
						else void owned.cleanup();
					}, idleTimeoutMs);
					idleTimer.unref();
				},
				cleanup: () => {
					if (cleanupPromise) return cleanupPromise;
					if (idleTimer) clearTimeout(idleTimer);
					if (transport.sessionId) sessions.delete(transport.sessionId);
					cleanupPromise = Promise.resolve().then(async () => {
						try {
							await mcpServer.close();
						} catch (error) {
							logger.error(
								{ error: getErrorMessage(error) },
								"MCP HTTP session cleanup failed"
							);
						} finally {
							try {
								await transport.close();
							} catch (error) {
								logger.error(
									{ error: getErrorMessage(error) },
									"MCP HTTP transport cleanup failed"
								);
							} finally {
								allSessions.delete(owned);
							}
						}
					});
					return cleanupPromise;
				}
			};
			session = owned;
			created = true;
			allSessions.add(owned);
			transport.onclose = () => {
				void owned.cleanup();
			};
			await mcpServer.connect(transport);
			if (closing || cleanupPromise) {
				await owned.cleanup();
				return;
			}
			await transport.handleRequest(req, res, body);
			if (!transport.sessionId || res.statusCode >= 400) await owned.cleanup();
		} catch (err) {
			logger.error({ error: getErrorMessage(err) }, "MCP HTTP request failed");
			if (created && session) await session.cleanup();
			if (!res.headersSent) reply(res, 500, "Internal Server Error");
			else res.end();
		} finally {
			if (session && req.method === "POST") {
				session.activePosts--;
				session.touch();
			}
		}
	});
	httpServer.requestTimeout = 60_000;
	httpServer.headersTimeout = 10_000;

	const close = (): Promise<void> => {
		if (closePromise) return closePromise;
		closing = true;
		closePromise = Promise.resolve().then(async () => {
			logger.info("Shutting down HTTP server...");
			const stopped = new Promise<void>((resolve) => httpServer.close(() => resolve()));
			httpServer.closeAllConnections();
			await Promise.allSettled([...allSessions].map((session) => session.cleanup()));
			await stopped;
		});
		return closePromise;
	};

	await new Promise<void>((resolve, reject) => {
		httpServer.once("error", reject);
		httpServer.listen(port, host, () => {
			httpServer.removeListener("error", reject);
			resolve();
		});
	});

	const address = httpServer.address();
	const boundPort = typeof address === "object" && address ? address.port : port;
	const endpointHost =
		host === "0.0.0.0" ? DEFAULT_HTTP_HOST : host === "::" || host === "[::]" ? "::1" : host;
	const url = `http://${hostname(endpointHost)}:${boundPort}${path}`;
	logger.info({ host, port: boundPort, path }, "ServiceNow MCP server started (Streamable HTTP)");
	console.error(`ServiceNow MCP Streamable HTTP endpoint: ${url}`);
	if (auth.file) {
		// The path, never the value: stderr often ends up in client logs.
		console.error(
			`ServiceNow MCP HTTP bearer token ${auth.created ? "written to" : "read from"}: ${auth.file} ` +
				`(send "Authorization: Bearer <file contents>"; set SNC_MCP_HTTP_AUTH_TOKEN to choose your own)`
		);
	}
	return { url, close };
}
