# ServiceNow MCP Authentication

This directory contains the authentication implementation for the ServiceNow MCP project. The authentication system is designed to be modular and support multiple authentication methods:

- Basic Authentication (username/password)
- Token-based Authentication
- OAuth Authentication
- Browser-captured instance credentials, served by the companion of the MCP Connector for ServiceNow browser extension

## Authentication Methods

### Basic Authentication

Basic authentication uses a username and password to authenticate with ServiceNow. This is the simplest authentication method but less secure than token-based or OAuth authentication.

### Token-based Authentication

Token-based authentication uses a token obtained from ServiceNow to authenticate API requests. The token is obtained using a username and password and has an expiration time.

### OAuth Authentication

OAuth authentication uses the OAuth 2.0 protocol to authenticate with ServiceNow. This is the most secure authentication method and supports refresh tokens.

The OAuth implementation supports two flows:

1. **Refresh Token Flow**: If a refresh token is provided, it will be used to obtain new access tokens when needed.
2. **Password Grant Flow**: If no refresh token is provided but username and password are available, the system will automatically obtain both access and refresh tokens using the password grant type.

### Browser-Captured Instance Credentials

The MCP Connector for ServiceNow browser extension captures session credentials from instances you are logged into, and its local companion serves them to this server. The `instance` toolset and every `instanceUrl` argument use them.

**Requirements:**
- The MCP Connector for ServiceNow browser extension must be installed
- Its companion must be running (default port: 9999, `SNC_COMPANION_PORT`)
- You must authenticate at least once per instance through the browser

### Instance Credentials

All reads of the companion credential store go through [instanceCredentials.ts](instanceCredentials.ts), the sole reader. Entries are keyed by origin, captured by the "Connect to servicenow-mcp" button or the `/snmcp_capture` page (`CAPTURE_PATH` in [capturePath.ts](capturePath.ts)), read by generic tools, and acted on through `withAuthRetry(instanceUrl, fn)` → `resolveInstanceContext`.

- **Secret read** — `/mcp/credentials/instance?instanceUrl=<origin>`.
- **Peek-only lookups** — `peekInstanceCredentials(instanceUrl)` inspects one origin's stored entry without opening a browser, polling, or writing the cache. `listStoredInstances()` makes exactly one schema-v3 bulk request to `/mcp/credentials/instances`, strictly validates the safe metadata envelope, and returns only stored origins with `credentialPresent` plus optional `lastVerification`. `peekStoredInstanceStatus(instanceUrl)` is the single-origin form: it makes that same one bulk request and filters it in memory, returning `null` when the origin is not in the store.
- **Tool contract** — `list_instances` uses `listStoredInstances()` for both unfiltered and origin-filtered calls and reports `instances`. The bulk request is `GET /mcp/credentials/instances?include=lastCapturedAt`; every parsed item carries `lastCapturedAt` (`null` when an older companion ignores the query).
- **User-initiated re-authentication** — `reauthenticate_instance` snapshots the bulk metadata, opens the capture page, then polls that same metadata with `awaitRecapture` ([credentialRecapture.ts](credentialRecapture.ts)) until `captureObserved` sees a new capture: `lastCapturedAt` moving forward, the entry appearing or leaving a tombstone, or evidence resetting to `null`. No secret is read, so the tool never reaches the action path. Filtering happens in memory; no per-instance fallback exists. Unreachable, malformed, or unsupported stores return explicit errors.
- **Action path** — `resolveInstanceContext(instanceUrl)` returns cached or freshly read credentials and may trigger the browser-auth flow when none exist. Only action tools go through it.
- **Recovery** — `withAuthRetry` runs one bounded 401 recovery. Step 1 after a 401 is read-only, so an action opens at most one browser tab.

### Resolution and 401 recovery in detail

**Resolution flow (no creds yet):**
1. `resolveContext(instanceUrl)` in [contextResolver.ts](contextResolver.ts) delegates to `resolveInstanceContext` in [instanceCredentials.ts](instanceCredentials.ts).
2. `instanceCredentials.ts` — the single instance-credentials service that owns ALL credential reads — calls `GET http://localhost:<SNC_COMPANION_PORT>/mcp/credentials/instance?instanceUrl=<origin>`.
3. If there are still no credentials, opens `${instanceUrl}/login.do?sysparm_url=/snmcp_capture` in the browser and polls every 2s up to 60s. (We use `/login.do?sysparm_url=...` — not `/snmcp_capture` directly — because ServiceNow's SAML `RelayState` is unreliable; `sysparm_url` is stored server-side and survives the SSO round-trip.)
4. Concurrent calls for the same instance share one browser tab via `pendingAuthFlows`.
5. A 5-minute positive cache per URL prevents redundant fetches.
6. Defensive: if the companion returns creds keyed by a different origin than requested, throws "Credential isolation violation".

**Peek-only lookups:** `peekInstanceCredentials(instanceUrl)` reads one stored origin but NEVER opens the browser, polls, or writes the cache. `listStoredInstances()` makes exactly one strict schema-v3 bulk request; `peekStoredInstanceStatus(instanceUrl)` reuses that same single bulk request and filters it in memory to one origin (returning `null` when the store does not hold it). `list_instances`, `get_instance_info`, and `search_instance_apps` all read status this way and never fall back to per-instance fan-out. `get_instance_info` / `search_instance_apps` run their peek BEFORE their table calls and act on four distinct states — missing origin and rejection tombstone answer with a `hint` and no instance contact, while present-unverified and present-verified generations proceed through the action path. Only action tools may call `resolveInstanceContext`, which can trigger the browser-auth flow.

**401 auto-retry flow ([withAuthRetry.ts](withAuthRetry.ts)):**
On a 401 from any service request, the wrapper drains the response body and then does a two-phase recovery before surfacing the error:

1. **Newer generation**: drop the in-memory cache for that instance and re-resolve. If the local server now reports a *different* opaque generation ID (the user clicked the "Connect to servicenow-mcp" button or the extension auto-synced after session expiry), retry once with it — no rejection record, no browser tab. Generations are compared by ID, never by secret value.
2. **Rejected generation**: the same generation ID (or a re-resolve that failed) means the instance refused the credentials we just used. `recordCredentialVerification(origin, generationId, 401)` records that rejection through the companion, which clears the secrets and leaves a rejection tombstone. This write is **not** best effort — it is the only thing that prevents the refused generation from being reused, so a failed write fails the action instead of claiming the credentials were removed. Recovery then continues through `reauthenticateRejectedInstance(instanceUrl, generationId)`, which uses an already-stored newer generation when there is one, and otherwise runs the browser-auth flow above exactly once. The retry uses the new generation and records accepted evidence on a 2xx.

3. **Refused retry (terminal)**: if the one retry is itself answered with 401, the wrapper drains that body, records the rejection for the retried generation through the same conditional `recordCredentialVerification` call, and throws `CredentialRejectedError` (`code: "credential_rejected"`). No second browser flow opens, and the message tells the caller to inspect `list_instances` rather than repeat the action. The error's `refusal` classes the 401 by where the retried generation came from: `stale` (it was already in the store, so it may have expired too; the message says to re-authenticate) or `fresh_capture` (the context carries `capturedByBrowser`, set only when `reauthenticateRejectedInstance` ran the browser flow). Seconds-old credentials are not stale, so a `fresh_capture` refusal most likely means the instance refuses browser-session credentials for these requests; the message says another login is unlikely to help unless the capture was incomplete and names the way out (the instance administrator, or basic/token/OAuth via the startup instance). A credential belonging to another instance is not a class: the store is keyed by origin. The store applies the write conditionally, so a generation superseded while the retry was in flight is left alone; a failure to persist the rejection propagates instead of claiming the credentials were invalidated.

Nothing is deleted on a 401: a tombstone keeps the last observed rejection visible to `list_instances`. A tombstone is *recoverable* for the action path but is still not treated as a missing origin — a plain `resolveInstanceContext` on a tombstone surfaces the structured `credential_tombstone` error rather than opening another browser tab.

The wrapper retries at most once and opens at most one browser tab: step 1 is a read-only re-read (`refreshInstanceContext`), so only step 2's re-authentication can open one. A rejection write answered `not_found` (the entry is already gone) counts as done, since nothing is left to reuse. AuthService fallback path (when `instanceUrl` is undefined) skips retry entirely — those auth providers handle their own refresh.

## Configuration

Authentication is configured in the `.env` file or through environment variables:

```
# Base URL for ServiceNow instance
SNC_BASE_URL=https://your-instance.service-now.com

# Authentication type: 'basic', 'token', or 'oauth'
SNC_AUTH_TYPE=basic

# Basic and Token Auth credentials
# Also used for OAuth password grant if no refresh token is available
SNC_USER=your-username
SNC_PASS=your-password

# OAuth credentials
SNC_CLIENT_ID=your-client-id
SNC_CLIENT_SECRET=your-client-secret

# Token storage (for token and OAuth auth)
# For OAuth, if SNC_REFRESH_TOKEN is not provided but SNC_USER and SNC_PASS are,
# tokens will be automatically obtained using password grant
SNC_ACCESS_TOKEN=your-access-token
SNC_REFRESH_TOKEN=your-refresh-token

# Port of the companion for the MCP Connector for ServiceNow browser extension (default: 9999)
SNC_COMPANION_PORT=9999
```

## Usage

The authentication system is used automatically by the ServiceNow API services. You don't need to manually handle authentication in most cases.

If you need to get authentication headers for a custom API request, you can use the `AuthService`:

```typescript
import { AuthService } from '../auth/index.js';

// Get authentication headers
const authService = AuthService.getInstance();
const authHeaders = await authService.getAuthHeaders();

// Use the headers in your API request
const response = await request(url, {
  headers: {
    ...authHeaders,
    Accept: 'application/json',
    'Content-Type': 'application/json'
  }
});
```

Credential headers are identity only (`Cookie`, `X-UserToken`); every request declares its own `Accept`/`Content-Type`.
