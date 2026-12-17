/**
 * Native browser-SSO capture.
 *
 * This is how the server authenticates without a service account: it drives a
 * real Chrome/Edge/Chromium window (via playwright-core) against the
 * instance, lets the user complete whatever login the instance is configured
 * for (SAML/SSO, MFA, local form — anything a browser can do), and then reads
 * the two identity headers every ServiceNow REST call accepts:
 *
 *   - `Cookie`  — the session cookies for the origin
 *   - `X-UserToken` — the page's `window.g_ck` session token
 *
 * The browser runs with a persistent profile under the server's state dir, so
 * the SSO/IdP session survives server restarts: the next capture usually
 * succeeds headlessly ("silent") with no window and no user interaction.
 *
 * Captures are serialized — a persistent profile cannot be opened by two
 * browser processes at once.
 */
import { logger } from "@utils/logger.js";
import path from "path";
import { stateDir } from "./localCredentialStore.js";
import { newGenerationId, type SecretCredentialEntry } from "./storeTypes.js";

export interface CaptureOptions {
	/**
	 * `true` opens a visible window and waits for the user to finish logging
	 * in. `false` runs headless and returns null unless the profile already
	 * holds a live session for the origin.
	 */
	interactive: boolean;
	/** How long an interactive login may take before giving up. */
	timeoutMs?: number;
}

export const SILENT_CAPTURE_TIMEOUT_MS = 25_000;
export const INTERACTIVE_CAPTURE_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 2_000;

/** Where the capture browser keeps its profile (cookies, IdP session). */
export function browserProfileDir(): string {
	return process.env.SNOWPASS_BROWSER_PROFILE_DIR || path.join(stateDir(), "browser-profile");
}

/** Serialize captures: one persistent-profile browser at a time. */
let captureQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const run = captureQueue.then(task, task);
	captureQueue = run.catch(() => undefined);
	return run;
}

type PlaywrightChromium = typeof import("playwright-core").chromium;

async function loadChromium(): Promise<PlaywrightChromium> {
	try {
		const mod = await import("playwright-core");
		return mod.chromium;
	} catch {
		throw new Error(
			"browser_auth_unavailable: playwright-core is not installed, so the browser-SSO " +
				"login cannot run. Reinstall the server's dependencies (npm install), or switch " +
				"to basic/token/oauth auth via SNOWPASS_AUTH_TYPE."
		);
	}
}

interface LaunchAttempt {
	channel?: string;
	executablePath?: string;
	label: string;
}

function launchAttempts(): LaunchAttempt[] {
	const attempts: LaunchAttempt[] = [];
	const explicitPath = process.env.SNOWPASS_BROWSER_PATH;
	const explicitChannel = process.env.SNOWPASS_BROWSER_CHANNEL;
	if (explicitPath) attempts.push({ executablePath: explicitPath, label: explicitPath });
	if (explicitChannel) attempts.push({ channel: explicitChannel, label: explicitChannel });
	attempts.push({ channel: "chrome", label: "Google Chrome" });
	attempts.push({ channel: "msedge", label: "Microsoft Edge" });
	// No channel: playwright-core's downloaded chromium, if the user ran
	// `npx playwright-core install chromium` (or playwright is present).
	attempts.push({ label: "bundled Chromium" });
	return attempts;
}

type LaunchedContext = Awaited<ReturnType<PlaywrightChromium["launchPersistentContext"]>>;

async function launchContext(headless: boolean): Promise<LaunchedContext> {
	const chromium = await loadChromium();
	const failures: string[] = [];
	for (const attempt of launchAttempts()) {
		try {
			return await chromium.launchPersistentContext(browserProfileDir(), {
				headless,
				channel: attempt.channel,
				executablePath: attempt.executablePath,
				viewport: headless ? undefined : null,
				args: ["--no-first-run", "--no-default-browser-check"]
			});
		} catch (error) {
			failures.push(
				`${attempt.label}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`
			);
		}
	}
	throw new Error(
		"browser_auth_unavailable: no usable browser found for the SSO login window. " +
			"Install Google Chrome or Microsoft Edge, set SNOWPASS_BROWSER_PATH to a Chromium binary, " +
			"or run `npx playwright-core install chromium`. Attempts: " +
			failures.join(" | ")
	);
}

/**
 * Read `window.g_ck` from a page, or "" when the page has none / is foreign.
 */
async function readToken(page: import("playwright-core").Page, origin: string): Promise<string> {
	try {
		if (!page.url().startsWith(origin)) return "";
		const token = await page.evaluate(() => {
			const w = window as unknown as { g_ck?: unknown };
			return typeof w.g_ck === "string" ? w.g_ck : "";
		});
		return token || "";
	} catch {
		return ""; // page navigating, closed, or cross-origin — not an error
	}
}

/**
 * A g_ck also exists on login/guest pages, so possession of a token is not
 * proof of a session. Prove it by making the page call a REST endpoint with
 * the token: anything but 401 means the session is live (403 just means the
 * user lacks rights on the probe table, which is still an authenticated
 * answer).
 */
async function tokenIsAuthenticated(
	page: import("playwright-core").Page,
	token: string
): Promise<boolean> {
	try {
		const status = await page.evaluate(async (userToken) => {
			const res = await fetch(
				"/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id",
				{
					headers: { "X-UserToken": userToken, Accept: "application/json" }
				}
			);
			return res.status;
		}, token);
		return status !== 401;
	} catch {
		return false;
	}
}

async function cookieHeaderFor(context: LaunchedContext, origin: string): Promise<string> {
	const cookies = await context.cookies(origin);
	return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

async function captureFromContext(
	context: LaunchedContext,
	origin: string
): Promise<SecretCredentialEntry | null> {
	for (const page of context.pages()) {
		const token = await readToken(page, origin);
		if (token && (await tokenIsAuthenticated(page, token))) {
			const cookie = await cookieHeaderFor(context, origin);
			if (!cookie) return null;
			return {
				instanceUrl: origin,
				token,
				cookie,
				generationId: newGenerationId(),
				capturedAt: new Date().toISOString()
			};
		}
	}
	return null;
}

/**
 * Capture a live ServiceNow session for `origin`.
 *
 * Silent mode (interactive: false): headless page load of the instance; if the
 * persistent profile still holds a session (instance or IdP side), the
 * instance logs the browser straight in and the capture returns, all without
 * a window. Returns null when a login would be needed.
 *
 * Interactive mode: opens a visible window on the instance's login page and
 * polls until a logged-in page appears (the user may be bounced through any
 * IdP) or the timeout passes.
 */
export async function captureInstanceSession(
	origin: string,
	options: CaptureOptions
): Promise<SecretCredentialEntry | null> {
	return enqueue(async () => {
		const timeoutMs =
			options.timeoutMs ??
			(options.interactive ? INTERACTIVE_CAPTURE_TIMEOUT_MS : SILENT_CAPTURE_TIMEOUT_MS);
		const context = await launchContext(!options.interactive);
		try {
			const page = context.pages()[0] ?? (await context.newPage());
			// navpage.do is a classic, always-present authenticated entry point
			// that renders with g_ck in every UI generation; an unauthenticated
			// browser gets bounced to the instance's configured login (local
			// form or IdP redirect) instead.
			await page
				.goto(`${origin}/navpage.do`, {
					waitUntil: "domcontentloaded",
					timeout: Math.min(timeoutMs, 30_000)
				})
				.catch(() => undefined); // SSO redirect chains can abort the first navigation
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const entry = await captureFromContext(context, origin);
				if (entry) {
					logger.info("Captured browser session", {
						origin,
						interactive: options.interactive
					});
					return entry;
				}
				if (Date.now() >= deadline || context.pages().length === 0) {
					if (options.interactive) {
						throw new Error(
							`browser_login_timeout: no completed login on ${origin} within ${Math.round(
								timeoutMs / 1000
							)}s. Finish the login in the window the server opened, then retry the tool. ` +
								`If no window opened, check that a desktop browser is available on this machine.`
						);
					}
					return null;
				}
				await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
			}
		} finally {
			await context.close().catch(() => undefined);
		}
	});
}
