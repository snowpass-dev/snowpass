/**
 * The companion HTTP API (contract v3), plain node:http on 127.0.0.1 only.
 *
 * `createRequestHandler(ctx)` is the request pipeline; process startup (bind,
 * home lock, key/store/token loading, endpoint.json) is orchestrated by
 * bootstrap.ts, which hands the loaded store and auth registry over through
 * `ctx.runtime()`. Until then every route except GET /health answers 503
 * `starting`.
 *
 * Every request passes, in order:
 *   1. Host check — `127.0.0.1:<port>` / `localhost:<port>` (+ --allow-host),
 *      else 403 host_rejected (DNS-rebinding defence).
 *   2. OPTIONS → 403: there is no CORS, and no Access-Control-* header is ever sent.
 *   3. Origin rule — absent: allowed. Present: must be `chrome-extension://<id>`,
 *      else 403 origin_rejected.
 *   4. GET /health: unauthenticated liveness, a hint only (clients trust a
 *      companion only after a proven response).
 *      POST /companion/pairing/complete: chrome-extension Origin required
 *      before the (≤ 4 KiB) body is read; proves knowledge of the pairing code.
 *   5. Everything else: `Authorization: SNMCP-HMAC …` (see protocol.ts). Header
 *      shape, principal and ±120 s clock window are checked BEFORE the body is
 *      read; then the signature over method, raw request-target (req.url
 *      verbatim), ts, nonce and body digest, and the nonce against the replay
 *      cache. Any failure: 401 unauthorized, no detail. A full replay cache:
 *      429 rate_limited.
 *   6. From here every response, errors included, carries
 *      `X-Snmcp-Proof` = HMAC(authKey, nonce, status, body digest): an ext
 *      principal whose Origin differs from the pinned one gets 403
 *      origin_rejected, an unknown path 404, a wrong method 405, the wrong
 *      role 403 forbidden_role.
 *   7. Bodies: JSON only, at most 1 MiB (413 payload_too_large).
 * Secrets travel only `sealed` (AES-256-GCM under the principal's seal key,
 * bound to the request nonce). Errors use `{ success:false, error:{ code, message } }`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "pino";
import {
	AuthFailure,
	AuthRegistry,
	type PairingSummary,
	type Principal,
	type Role
} from "./auth.js";
import {
	CONTRACT_VERSION,
	MAX_BODY_BYTES,
	SCHEMA_VERSION,
	SERVICE_NAME,
	type ManagedBy
} from "./constants.js";
import { KeyConfigError } from "./crypto.js";
import { readFileIfExists } from "./fsutil.js";
import { PairingError, PairingManager } from "./pairing.js";
import {
	PROOF_HEADER,
	SealError,
	pairingResponseProof,
	responseProof,
	sealPairingToken,
	sealSecrets,
	unsealSecrets
} from "./protocol.js";
import { CredentialStore, StoreError } from "./store.js";
import {
	parseInstanceUrl,
	parseLabel,
	parseSecrets,
	parseUserName,
	parseVerificationBody
} from "./validation.js";

export const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-z0-9]{1,64}$/;

/** A capture intent lives this long; registering it again extends it. */
export const CAPTURE_INTENT_TTL_MS = 10 * 60 * 1000;
/** At most this many origins have a live intent (the oldest is dropped). */
export const MAX_CAPTURE_INTENTS = 64;
/** POST /companion/pairing/complete bodies are tiny; refuse anything larger. */
export const PAIRING_BODY_LIMIT = 4 * 1024;

export interface EndpointInfo {
	port: number;
	pid: number;
	version: string;
	startedAt: string;
	managedBy: ManagedBy;
}

/** What the request handler needs once startup has loaded the store. */
export interface CompanionRuntime {
	store: CredentialStore;
	auth: AuthRegistry;
}

export interface RequestHandlerContext {
	/** The bound port (Host check, printed pairing codes). */
	port(): number;
	version: string;
	managedBy: ManagedBy;
	/** Extra Host header names accepted besides 127.0.0.1 and localhost. */
	allowHosts?: string[];
	logger?: Logger;
	/** Timestamps in responses and pairing-code expiry. */
	now?: () => Date;
	/** null until startup has finished: every route but /health answers 503 starting. */
	runtime(): CompanionRuntime | null;
	/**
	 * Called after the 202 of POST /companion/shutdown has been sent; `restart`
	 * is true when the MCP asked for a version-skew restart ({"restart":true}).
	 */
	requestShutdown(request?: { restart?: boolean }): void;
}

export type CompanionRequestHandler = ((req: IncomingMessage, res: ServerResponse) => void) & {
	/** The pairing-code manager (single active code). */
	readonly pairing: PairingManager;
	/** Origins the MCP asked the extension to capture (in memory only). */
	readonly captureIntents: CaptureIntents;
};

type HttpError = { status: number; code: string; message: string };

const httpError = (status: number, code: string, message: string): HttpError => ({
	status,
	code,
	message
});

const isHttpError = (error: unknown): error is HttpError =>
	!!error && typeof error === "object" && "status" in error && "code" in error;

interface RouteContext {
	url: URL;
	principal: Principal;
	/** The request nonce: sealed values in this exchange are bound to it. */
	nonce: string;
	body: Record<string, unknown>;
	origin: string | undefined;
	runtime: CompanionRuntime;
}

interface RouteResult {
	status?: number;
	body: Record<string, unknown>;
	after?: () => void;
}

interface Route {
	method: "GET" | "POST" | "DELETE";
	path: string;
	roles: Role[];
	body?: "json" | "optional" | "none";
	handle(context: RouteContext): Promise<RouteResult> | RouteResult;
}

const SECURITY_HEADERS = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "no-store",
	"x-content-type-options": "nosniff"
};

/** In-memory capture intents: origin → expiry (ms). */
export class CaptureIntents {
	private readonly intents = new Map<string, number>();

	constructor(private readonly clock: () => number) {}

	register(origin: string): number {
		const now = this.clock();
		this.prune(now);
		const expiresAt = now + CAPTURE_INTENT_TTL_MS;
		this.intents.delete(origin);
		this.intents.set(origin, expiresAt);
		while (this.intents.size > MAX_CAPTURE_INTENTS) {
			this.intents.delete(this.intents.keys().next().value as string);
		}
		return expiresAt;
	}

	list(): Array<{ instanceUrl: string; expiresAt: string }> {
		this.prune(this.clock());
		return [...this.intents.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([instanceUrl, expiresAt]) => ({
				instanceUrl,
				expiresAt: new Date(expiresAt).toISOString()
			}));
	}

	consume(origin: string): boolean {
		return this.intents.delete(origin);
	}

	clear(): void {
		this.intents.clear();
	}

	private prune(now: number): void {
		for (const [origin, expiresAt] of this.intents)
			if (expiresAt <= now) this.intents.delete(origin);
	}
}

function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const tooLarge = () =>
			httpError(413, "payload_too_large", `Request body exceeds ${limit} bytes`);
		const declared = Number(req.headers["content-length"] ?? 0);
		if (Number.isFinite(declared) && declared > limit) {
			req.resume();
			reject(tooLarge());
			return;
		}
		const chunks: Buffer[] = [];
		let size = 0;
		let done = false;
		req.on("data", (chunk: Buffer) => {
			if (done) return;
			size += chunk.length;
			if (size > limit) {
				done = true;
				req.resume();
				reject(tooLarge());
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (!done) {
				done = true;
				resolve(Buffer.concat(chunks));
			}
		});
		req.on("error", (error) => {
			if (!done) {
				done = true;
				reject(error);
			}
		});
	});
}

function parseJsonBody(req: IncomingMessage, raw: Buffer): Record<string, unknown> {
	const text = raw.toString("utf8");
	if (!text.trim()) return {};
	const type = String(req.headers["content-type"] ?? "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	if (type !== "application/json") {
		throw httpError(415, "unsupported_media_type", "Request bodies must be application/json");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw httpError(400, "invalid_json", "Request body is not valid JSON");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw httpError(400, "invalid_body", "Request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

/** The URL of an origin-form request-target ("/path?query"), else null. */
export function parseTarget(target: string): URL | null {
	if (!/^\/(?!\/)/.test(target)) return null;
	try {
		return new URL(target, "http://127.0.0.1");
	} catch {
		return null;
	}
}

export async function readEndpointFile(file: string): Promise<EndpointInfo | null> {
	const raw = await readFileIfExists(file).catch(() => null);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as EndpointInfo;
		return Number.isInteger(parsed?.port) && parsed.port > 0 && parsed.port < 65536
			? parsed
			: null;
	} catch {
		return null;
	}
}

/** Pairings visible to a principal: all for the MCP, only its own for an extension. */
function visiblePairings(principal: Principal, all: PairingSummary[]): PairingSummary[] {
	return principal.role === "mcp" ? all : all.filter((p) => p.id === principal.id);
}

export function createRequestHandler(ctx: RequestHandlerContext): CompanionRequestHandler {
	const log = ctx.logger;
	const now = ctx.now ?? (() => new Date());
	const allowHosts = (ctx.allowHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean);
	const pairing = new PairingManager({ port: () => ctx.port(), now: () => now().getTime() });
	const captureIntents = new CaptureIntents(() => now().getTime());

	function hostAllowed(host: string | undefined): boolean {
		if (!host) return false;
		const value = host.trim().toLowerCase();
		const port = ctx.port();
		const names = ["127.0.0.1", "localhost", ...allowHosts];
		return names.some(
			(name) => value === `${name}:${port}` || (name.includes(":") && value === name)
		);
	}

	const routes: Route[] = [
		{
			method: "GET",
			path: "/companion/status",
			roles: ["mcp", "ext"],
			handle: ({ principal, runtime: { store, auth } }) => {
				const status = store.status();
				return {
					body: {
						success: true,
						serverTime: now().toISOString(),
						keySource: status.keySource,
						storeRecovered: status.storeRecovered,
						instanceCount: store.instanceCount,
						pairings: visiblePairings(principal, auth.list())
					}
				};
			}
		},
		{
			method: "GET",
			path: "/mcp/credentials/instances",
			roles: ["mcp", "ext"],
			handle: ({ runtime: { store } }) => ({
				body: {
					success: true,
					schemaVersion: SCHEMA_VERSION,
					serverTime: now().toISOString(),
					instances: store.listInstances()
				}
			})
		},
		{
			method: "GET",
			path: "/mcp/credentials/instance",
			roles: ["mcp"],
			handle: ({ url, principal, nonce, runtime: { store } }) => {
				const origin = parseInstanceUrl(
					url.searchParams.get("instanceUrl") ?? undefined,
					"instanceUrl query parameter is required"
				);
				const entry = store.getInstance(origin);
				// A tombstone (both secrets null) is still an entry: 200, not 404.
				if (!entry)
					throw new StoreError(
						"not_found",
						`No credentials for instanceUrl="${origin}"`,
						404
					);
				return {
					body: {
						success: true,
						schemaVersion: SCHEMA_VERSION,
						instanceUrl: origin,
						generationId: entry.generationId,
						// Always sealed, tombstones included, so the shape never varies.
						sealed: sealSecrets(principal.sealKey, nonce, {
							token: entry.token || null,
							cookie: entry.cookie || null
						}),
						lastVerification: entry.lastVerification
					}
				};
			}
		},
		{
			method: "POST",
			path: "/mcp/credentials/instance",
			roles: ["ext"],
			body: "json",
			handle: async ({ body, principal, nonce, runtime: { store } }) => {
				const origin = parseInstanceUrl(body.instanceUrl);
				if ("token" in body || "cookie" in body) {
					throw new StoreError(
						"credentials_invalid",
						"token and cookie must be sent sealed",
						400
					);
				}
				let opened;
				try {
					opened = unsealSecrets(principal.sealKey, nonce, body.sealed);
				} catch (error) {
					if (!(error instanceof SealError)) throw error;
					throw new StoreError(
						body.sealed === undefined ? "credentials_required" : "credentials_invalid",
						body.sealed === undefined
							? "sealed credentials are required"
							: "sealed credentials could not be opened",
						400
					);
				}
				const secrets = parseSecrets({ token: opened.token, cookie: opened.cookie });
				const userName = parseUserName(body.userName);
				// A caller-supplied generationId is ignored: the companion owns generations.
				const entry = await store.setInstance(origin, { ...secrets, userName });
				captureIntents.consume(origin);
				return {
					body: {
						success: true,
						schemaVersion: SCHEMA_VERSION,
						instanceUrl: origin,
						generationId: entry.generationId
					}
				};
			}
		},
		{
			method: "POST",
			path: "/mcp/credentials/instance/verification",
			roles: ["mcp"],
			body: "json",
			handle: async ({ body, runtime: { store } }) => {
				const origin = parseInstanceUrl(body.instanceUrl);
				const { generationId, statusCode } = parseVerificationBody(body);
				const entry = await store.recordVerification(origin, generationId, statusCode);
				return {
					body: {
						success: true,
						schemaVersion: SCHEMA_VERSION,
						instanceUrl: origin,
						generationId: entry.generationId,
						lastVerification: entry.lastVerification
					}
				};
			}
		},
		{
			method: "DELETE",
			path: "/mcp/credentials/instance",
			roles: ["mcp", "ext"],
			body: "optional",
			handle: async ({ url, body, runtime: { store } }) => {
				const origin = parseInstanceUrl(
					url.searchParams.get("instanceUrl") ?? body.instanceUrl
				);
				const deleted = await store.deleteInstance(origin);
				return { body: { success: true, instanceUrl: origin, deleted } };
			}
		},
		{
			method: "POST",
			path: "/companion/capture-intents",
			roles: ["mcp"],
			body: "json",
			handle: ({ body }) => {
				const origin = parseInstanceUrl(body.instanceUrl);
				const expiresAt = captureIntents.register(origin);
				return {
					body: {
						success: true,
						instanceUrl: origin,
						expiresAt: new Date(expiresAt).toISOString()
					}
				};
			}
		},
		{
			method: "GET",
			path: "/companion/capture-intents",
			roles: ["ext"],
			handle: () => ({ body: { success: true, intents: captureIntents.list() } })
		},
		{
			method: "POST",
			path: "/companion/pairing/start",
			roles: ["mcp"],
			body: "optional",
			handle: ({ body }) => {
				const { code, expiresAt } = pairing.start(parseLabel(body.label));
				log?.info("Pairing code issued");
				return { body: { success: true, code, expiresAt } };
			}
		},
		{
			method: "GET",
			path: "/companion/pairing/status",
			roles: ["mcp"],
			handle: ({ url }) => {
				const state = pairing.state(url.searchParams.get("code") ?? "");
				if (!state)
					throw httpError(400, "pairing_code_invalid", "code is not a pairing code");
				return { body: { success: true, state } };
			}
		},
		{
			method: "DELETE",
			path: "/companion/pairing",
			roles: ["mcp", "ext"],
			body: "optional",
			handle: async ({ url, principal, runtime: { auth } }) => {
				if (principal.role === "ext") {
					return { body: { success: true, removed: await auth.remove([principal.id]) } };
				}
				if (url.searchParams.get("all") === "1") {
					return { body: { success: true, removed: await auth.remove("all") } };
				}
				const id = url.searchParams.get("id");
				if (!id)
					throw httpError(400, "pairing_id_required", "Pass ?id=<pairingId> or ?all=1");
				return { body: { success: true, removed: await auth.remove([id]) } };
			}
		},
		{
			method: "POST",
			path: "/companion/shutdown",
			roles: ["mcp"],
			body: "optional",
			handle: ({ body }) => ({
				status: 202,
				body: { success: true },
				after: () => ctx.requestShutdown({ restart: body.restart === true })
			})
		},
		{
			method: "POST",
			path: "/companion/rotate-key",
			roles: ["mcp"],
			body: "optional",
			handle: async ({ body, runtime: { store } }) => {
				const to = body.to;
				if (to !== undefined && to !== "keychain" && to !== "file")
					throw httpError(400, "invalid_key_source", 'to must be "keychain" or "file"');
				const result = await store.rotateKey(to).catch((error: unknown) => {
					if (error instanceof KeyConfigError)
						throw httpError(409, "key_source_unavailable", error.message);
					throw error;
				});
				log?.info({ keySource: result.keySource }, "Store key rotated");
				return {
					body: { success: true, keyId: result.keyId, keySource: result.keySource }
				};
			}
		},
		{
			method: "POST",
			path: "/companion/reset",
			roles: ["mcp"],
			body: "json",
			handle: async ({ body, runtime: { store, auth } }) => {
				if (body.confirm !== true)
					throw httpError(400, "confirmation_required", 'Send {"confirm":true} to reset');
				await store.clear();
				const removedPairings = auth.forgetAll();
				captureIntents.clear();
				log?.warn("Companion reset: all credentials and pairings removed");
				return { body: { success: true, removedPairings } };
			}
		}
	];

	/** Write a JSON response; `prove` adds X-Snmcp-Proof over the exact bytes. */
	function send(
		res: ServerResponse,
		status: number,
		body: unknown,
		prove?: (status: number, payload: string) => string
	): void {
		if (res.headersSent) return;
		const payload = JSON.stringify(body);
		const headers: Record<string, string | number> = {
			...SECURITY_HEADERS,
			"content-length": Buffer.byteLength(payload)
		};
		if (prove) headers[PROOF_HEADER] = prove(status, payload);
		res.writeHead(status, headers);
		res.end(payload);
	}

	function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
		return { success: false, error: { code, message, ...extra } };
	}

	/** Map a thrown error to status + envelope. */
	function describeError(error: unknown): { status: number; body: unknown } {
		if (error instanceof StoreError) {
			if (error.httpStatus >= 500) log?.error({ code: error.code }, error.message);
			return {
				status: error.httpStatus,
				body: errorBody(
					error.code,
					error.message,
					error.storeSchemaVersion !== undefined
						? { storeSchemaVersion: error.storeSchemaVersion }
						: {}
				)
			};
		}
		if (error instanceof PairingError) {
			return { status: error.httpStatus, body: errorBody(error.code, error.message) };
		}
		if (isHttpError(error)) {
			return { status: error.status, body: errorBody(error.code, error.message) };
		}
		log?.error({ err: { message: (error as Error)?.message } }, "Unhandled companion error");
		return { status: 500, body: errorBody("internal_error", "Unexpected companion error") };
	}

	async function completePairing(
		req: IncomingMessage,
		res: ServerResponse,
		origin: string | undefined,
		runtime: CompanionRuntime
	): Promise<void> {
		if (!origin || !EXTENSION_ORIGIN.test(origin)) {
			send(
				res,
				403,
				errorBody("origin_rejected", "Pairing must come from a browser extension")
			);
			return;
		}
		const body = parseJsonBody(req, await readRawBody(req, PAIRING_BODY_LIMIT));
		// Checked and consumed synchronously: concurrent completes yield one success.
		const { code, label } = pairing.consume(body.clientNonce, body.codeProof);
		const clientNonce = body.clientNonce as string;
		let issued;
		try {
			issued = await runtime.auth.add(origin, label);
		} catch (error) {
			pairing.forget(code);
			throw error;
		}
		pairing.markCompleted(code, issued.pairing.id);
		if (issued.evicted) {
			log?.warn(
				{ pairingId: issued.evicted.id, extensionOrigin: issued.evicted.extensionOrigin },
				"Pairing limit reached: removed the least recently used pairing"
			);
		}
		log?.info({ pairingId: issued.pairing.id, extensionOrigin: origin }, "Extension paired");
		send(
			res,
			200,
			{
				success: true,
				pairingId: issued.pairing.id,
				sealedToken: sealPairingToken(code, clientNonce, issued.pairing.id, issued.token),
				contractVersion: CONTRACT_VERSION
			},
			(status, payload) => pairingResponseProof(code, clientNonce, status, payload)
		);
	}

	async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const started = Date.now();
		const target = req.url ?? "/";
		let path = "(invalid)";
		let role: Role | "none" = "none";
		// Set once the request is authenticated: every later response is proven.
		let prove: ((status: number, payload: string) => string) | undefined;
		try {
			if (!hostAllowed(req.headers.host)) {
				return send(res, 403, errorBody("host_rejected", "Host header is not allowed"));
			}
			// Origin-form request-targets only ("/path?query"): an absolute-form,
			// authority-form or "*" target, or one URL cannot parse, is a 400.
			const url = parseTarget(target);
			if (!url) {
				req.resume();
				return send(
					res,
					400,
					errorBody("invalid_request_target", "The request target must be a path")
				);
			}
			path = url.pathname;
			if (req.method === "OPTIONS") {
				return send(
					res,
					403,
					errorBody("preflight_rejected", "Cross-origin requests are not supported")
				);
			}
			const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
			if (req.headers.origin !== undefined && (!origin || !EXTENSION_ORIGIN.test(origin))) {
				return send(res, 403, errorBody("origin_rejected", "Origin is not allowed"));
			}
			const runtime = ctx.runtime();

			if (url.pathname === "/health") {
				if (req.method !== "GET") {
					return send(
						res,
						405,
						errorBody("method_not_allowed", "Method not allowed for this route")
					);
				}
				return send(res, 200, {
					service: SERVICE_NAME,
					version: ctx.version,
					contractVersion: CONTRACT_VERSION,
					managedBy: ctx.managedBy,
					state: runtime ? "ready" : "starting"
				});
			}
			if (!runtime) {
				return send(
					res,
					503,
					errorBody("starting", "The companion is starting; retry shortly")
				);
			}
			if (url.pathname === "/companion/pairing/complete") {
				if (req.method !== "POST") {
					return send(
						res,
						405,
						errorBody("method_not_allowed", "Method not allowed for this route")
					);
				}
				return await completePairing(req, res, origin, runtime);
			}

			const pre = runtime.auth.precheck(req.headers.authorization);
			if (pre instanceof AuthFailure) {
				req.resume();
				return send(res, pre.status, errorBody(pre.code, pre.message));
			}
			const raw = await readRawBody(req, MAX_BODY_BYTES);
			const principal = runtime.auth.verify(pre, {
				method: req.method ?? "GET",
				target,
				body: raw
			});
			if (principal instanceof AuthFailure) {
				if (principal.status === 429) {
					// The signature verified: the 429 can be proven.
					prove = (status, payload) =>
						responseProof(pre.principal.authKey, pre.parts.nonce, status, payload);
				}
				return send(
					res,
					principal.status,
					errorBody(principal.code, principal.message),
					prove
				);
			}
			const nonce = pre.parts.nonce;
			prove = (status, payload) => responseProof(principal.authKey, nonce, status, payload);
			role = principal.role;

			if (
				principal.role === "ext" &&
				origin !== undefined &&
				origin !== principal.pairing!.extensionOrigin
			) {
				return send(
					res,
					403,
					errorBody("origin_rejected", "Origin does not match the paired extension"),
					prove
				);
			}
			const candidates = routes.filter((r) => r.path === url.pathname);
			if (candidates.length === 0) {
				return send(res, 404, errorBody("route_not_found", "No such route"), prove);
			}
			const route = candidates.find((r) => r.method === req.method);
			if (!route) {
				return send(
					res,
					405,
					errorBody("method_not_allowed", "Method not allowed for this route"),
					prove
				);
			}
			if (!route.roles.includes(principal.role)) {
				return send(
					res,
					403,
					errorBody(
						"forbidden_role",
						`This route is not available to the ${principal.role} principal`
					),
					prove
				);
			}
			if (principal.pairing) runtime.auth.touch(principal.pairing);

			const body = route.body && route.body !== "none" ? parseJsonBody(req, raw) : {};
			const result = await route.handle({ url, principal, nonce, body, origin, runtime });
			send(res, result.status ?? 200, result.body, prove);
			result.after?.();
		} catch (error) {
			const { status, body } = describeError(error);
			send(res, status, body, prove);
		} finally {
			log?.debug(
				{
					method: req.method,
					path,
					status: res.statusCode,
					role,
					ms: Date.now() - started
				},
				"request"
			);
		}
	}

	const handler = ((req: IncomingMessage, res: ServerResponse) => {
		// Backstop: no request may ever turn into an unhandled rejection (which
		// would end the process and hand the port to whoever binds next).
		onRequest(req, res).catch((error: unknown) => {
			log?.error({ err: { message: (error as Error)?.message } }, "Request handler failed");
			try {
				send(res, 500, errorBody("internal_error", "Unexpected companion error"));
			} catch {
				// Nothing more can be sent.
			}
			if (!res.writableEnded) res.destroy();
		});
	}) as CompanionRequestHandler;
	Object.defineProperty(handler, "pairing", { value: pairing });
	Object.defineProperty(handler, "captureIntents", { value: captureIntents });
	return handler;
}
