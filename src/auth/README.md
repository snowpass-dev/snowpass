# Snowpass Authentication

This directory implements the server's authentication. Four auth types are supported:

- **Browser (default)** — a real browser SSO login; zero configuration
- **Basic** — username/password (`SNOWPASS_USER` / `SNOWPASS_PASS`)
- **Token** — token auth with auto-refresh (username/password bootstrap)
- **OAuth** — OAuth 2.0 (`SNOWPASS_CLIENT_ID` / `SNOWPASS_CLIENT_SECRET`)

Basic/token/OAuth are classic provider classes behind `AuthFactory` / `AuthService`
(singleton; supplies headers for calls without `instanceUrl` when one of those types is
configured). The rest of this document describes the browser path, which is the default
and the interesting one.

## Browser-SSO authentication

### Capture engine — [browserLogin.ts](browserLogin.ts)

playwright-core drives a Chrome/Edge/Chromium with a **persistent profile**
(`~/.snowpass/browser-profile`, override with `SNOWPASS_BROWSER_PROFILE_DIR` /
`SNOWPASS_STATE_DIR`). Two modes:

- **Silent** (`interactive: false`) — headless page load of the instance. If the
  profile still holds a live session (instance or IdP side), the instance logs the
  browser straight in and the capture returns with no window. Returns `null` when a
  human login would be needed.
- **Interactive** (`interactive: true`) — a visible window on the instance's login
  page. Whatever login the instance is configured for works (SAML/SSO, MFA, local
  form). The engine polls the window's pages until a logged-in page appears.

A capture reads the two identity headers ServiceNow's own UI uses for REST:
`Cookie` (session cookies for the origin) and `X-UserToken` (the page's `g_ck`).
Possession of a `g_ck` alone is not proof of a session — login/guest pages have one
too — so the engine validates it with an in-page REST probe (anything but 401 counts
as authenticated). Captures are serialized: one persistent profile, one browser.

Browser resolution order: `SNOWPASS_BROWSER_PATH` → `SNOWPASS_BROWSER_CHANNEL` → Chrome → Edge →
playwright's downloaded Chromium (`npx playwright-core install chromium`).

### Store — [localCredentialStore.ts](localCredentialStore.ts)

- **Secrets live in process memory only** and die with the server. The durable login
  is the browser profile itself; a restart re-derives the secret with a silent capture.
- **Safe metadata persists** atomically in `~/.snowpass/instances.json`: origins,
  capture times, accepted/rejected verification evidence, tombstones — never a secret.
- Every capture mints an opaque **generation ID**. Retry logic compares generations,
  never secret values. Verification writes are conditional on the generation, so a
  credential captured while a retry was in flight is never clobbered by that retry's
  verdict.

### Credential service — [instanceCredentials.ts](instanceCredentials.ts)

The single credential service; everything is keyed by instance origin.

- **Peeks never launch a browser**: `listStoredInstances`, `peekStoredInstanceStatus`,
  `peekInstanceCredentials`. Status and discovery tools use only these.
- **Action paths may**: `resolveInstanceContext` (silent capture first, then the
  interactive window), `reauthenticateRejectedInstance` (401 recovery),
  `reauthenticateInstanceInteractively` (the `reauthenticate_instance` tool — always
  opens the window, clears tombstones, lets the user switch accounts).
- A **rejection tombstone** is surfaced as `credential_tombstone`, never silently
  re-captured: recovering from a refusal is a deliberate act.
- Concurrent resolves for one origin join a single capture flow; a resolved entry is
  cached in memory with a 5-minute freshness marker.

Contexts carry identity-only headers (`Cookie`, `X-UserToken`); every request declares
its own `Accept`/`Content-Type`, so a credential can never rewrite a request's media
type.

### Per-call resolution — [contextResolver.ts](contextResolver.ts)

- Tool call **with `instanceUrl`** → the origin-keyed store (above).
- **Without `instanceUrl`**, startup type `browser` → `SNOWPASS_BASE_URL` through the same
  store (zero-credential installs work end to end); no `SNOWPASS_BASE_URL` → a guidance
  error telling the caller to pass `instanceUrl`.
- **Without `instanceUrl`**, startup type basic/token/oauth → `AuthService` headers
  (those providers refresh themselves; no recovery wrapper).

### Bounded 401 recovery — [withAuthRetry.ts](withAuthRetry.ts)

On a 401 from a store-backed request, the wrapper picks ONE recovery path and stops:

1. **Silent re-capture.** Drop the held entry, run one headless capture. A *different*
   generation → retry once, no rejection recorded.
2. **Rejection + one interactive login.** The same generation (or a failed silent
   capture) means the instance refused the credentials we used. Record the rejection —
   this write is mandatory; a failure (other than "entry already gone") aborts recovery
   so a refused generation is never reused — then run the interactive login exactly
   once and retry.

A 401 on the retry is terminal: the rejection is recorded and
`CredentialRejectedError` (`credential_rejected`) is thrown, classed `stale` (the retry
used an already-stored generation) or `fresh_capture` (the retry used the login that
just completed — the instance most likely refuses browser-session credentials for that
API; the message points at basic/token/OAuth as the startup instance instead). At most
one retry and one login window per action. Nothing is deleted: the tombstone keeps the
refusal visible to `list_instances`. Successful (2xx) requests record accepted
evidence, best effort.

## Configuration

```bash
# Default: nothing. SNOWPASS_AUTH_TYPE=browser needs zero env vars.

# Optional startup instance for calls without instanceUrl
SNOWPASS_BASE_URL=https://your-instance.service-now.com

# Credentialed modes (opt-in)
SNOWPASS_AUTH_TYPE=basic|token|oauth
SNOWPASS_USER=... SNOWPASS_PASS=...                      # basic, token
SNOWPASS_CLIENT_ID=... SNOWPASS_CLIENT_SECRET=...        # oauth

# Browser capture tuning
SNOWPASS_STATE_DIR=~/.snowpass
SNOWPASS_BROWSER_PROFILE_DIR=~/.snowpass/browser-profile
SNOWPASS_BROWSER_CHANNEL=chrome
SNOWPASS_BROWSER_PATH=/path/to/chromium
```

## Testing conventions

Never launch a real browser in tests: mock `@auth/browserLogin.js`
(`captureInstanceSession`), point `SNOWPASS_STATE_DIR` at a per-test temp dir, and reset
with `resetMetadataCache()` + `clearInstanceCredentialsCache()`. See
[instanceCredentials.test.ts](instanceCredentials.test.ts) for the canonical pattern.
