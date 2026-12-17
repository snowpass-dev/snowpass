# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Snowpass — an open MCP implementation that lets AI assistants work with any
ServiceNow instance. Its signature feature is **native browser-SSO authentication**: no
service account, no OAuth app registration. The first tool call against an instance opens
a real browser login; the captured session (`Cookie` + `X-UserToken`) identifies every
request afterwards. Basic/token/OAuth remain as opt-in startup auth types.

The README is written as an agent-facing skill: it is the canonical setup/operations
playbook. Keep it that way when editing.

## Build & Development Commands

```bash
npm run dev            # run from source (tsx, no build)
npm run debug          # dev with verbose logging
npm run build          # tsc + tsc-alias → dist/
npm start              # run dist/index.js
npm test               # vitest, all tests once
npm run test:watch     # vitest watch mode
npm run format         # prettier --write
npm run inspect        # MCP Inspector against the working tree
```

## Architecture

- **Entry**: [src/index.ts](src/index.ts) → validates config, starts server.
- **Server**: [src/server/index.ts](src/server/index.ts) — one MCP `Server` per
  connection; stdio default, opt-in Streamable HTTP in [src/server/http/](src/server/http/).
- **Config**: [src/config/index.ts](src/config/index.ts). `SNOWPASS_AUTH_TYPE` defaults to
  `browser`, which requires **zero** env vars (`SNOWPASS_BASE_URL` optional). Telemetry is
  disabled unless the user configures their own endpoint — never add a phone-home default.

### Authentication (the part to be careful with)

- [src/auth/browserLogin.ts](src/auth/browserLogin.ts) — the native capture engine.
  playwright-core drives a persistent-profile Chrome/Edge/Chromium
  (`~/.snowpass/browser-profile`). Silent mode = headless re-capture when the
  profile still holds a session; interactive mode = visible login window, polls for a
  logged-in page (validated by an in-page REST probe — a `g_ck` alone can belong to a
  guest page). Captures are serialized (one profile, one browser).
- [src/auth/localCredentialStore.ts](src/auth/localCredentialStore.ts) — secrets in
  memory only; safe metadata (capture times, accepted/rejected evidence, tombstones)
  persisted atomically to `~/.snowpass/instances.json`. Never write a secret to disk.
- [src/auth/instanceCredentials.ts](src/auth/instanceCredentials.ts) — the single
  credential service. Peeks (`listStoredInstances`, `peekStoredInstanceStatus`,
  `peekInstanceCredentials`) NEVER launch a browser; only action paths
  (`resolveInstanceContext`, `reauthenticateRejectedInstance`,
  `reauthenticateInstanceInteractively`) may. A rejection tombstone is surfaced
  (`credential_tombstone`), never silently re-captured.
- [src/auth/withAuthRetry.ts](src/auth/withAuthRetry.ts) — bounded 401 recovery:
  (1) silent re-capture, retry if the generation changed; (2) record the rejection
  (mandatory write — a failure stops recovery), one interactive re-auth, one retry;
  a second 401 throws `credential_rejected` (`stale` vs `fresh_capture`). At most one
  retry and one login window per action, plus one exception: a 401 that says the
  session is still logged in and returns a new token (`X-UserToken-Response`) gets one
  browser-free retry with that token first. Response `Set-Cookie` values refresh the
  held cookies in memory (same generation, never written to disk).
- [src/auth/contextResolver.ts](src/auth/contextResolver.ts) — per-call context:
  `instanceUrl` → origin-keyed store; no `instanceUrl` + browser type → `SNOWPASS_BASE_URL`
  through the same store; no `instanceUrl` + basic/token/oauth → `AuthService`
  (no retry wrapper, providers refresh themselves).

Invariants: peek vs action separation; generation IDs (never secret values) decide
retry equality; credential headers are identity-only (`Cookie`, `X-UserToken`) — every
request declares its own `Accept`/`Content-Type`.

### Tools & toolsets

Tools live under [src/tools/](src/tools/) by category; each file exports one
`defineTool({...})` entry and each category's `index.ts` exports its toolset. The
registry ([src/toolsets/index.ts](src/toolsets/index.ts)) derives listing, dispatch,
write-guard gating and telemetry keys from those entries. 10 toolsets: `table`,
`security`, `attachment`, `application`, `script_include`, `instance`,
`service_portal`, `scripting`, `debugging`, `update_set` (all enabled by default;
`SNOWPASS_TOOLSETS` filters).

Generic tools accept an optional `instanceUrl` (shared schema fragment in
[src/tools/instanceUrlSchema.ts](src/tools/instanceUrlSchema.ts)) and route requests
through `withAuthRetry(instanceUrl, fn)`.

Service functions ([src/services/](src/services/)) use undici, build URLs inside the
`withAuthRetry` callback, and never let credentials set content negotiation.

### Write safety

[src/server/toolHandler.ts](src/server/toolHandler.ts) is the single dispatch point and
enforces the write guard ([src/config/writePolicy.ts](src/config/writePolicy.ts)):
`SNOWPASS_WRITE_ENABLED`, `SNOWPASS_SCRIPTING_ENABLED`, table/field denylists, scope prefixes,
plus a JSONL audit trail (names and hashes, never values). Mutating tools must declare
`mutates: true` and a `writeGuard`.

## Testing conventions

- Vitest; unit tests beside their modules (`*.test.ts`).
- Auth tests mock `browserLogin.ts` (`captureInstanceSession`) — never launch a real
  browser in tests.
- Telemetry tests must pass `stateDirOverride` (temp dir); credential-store tests must
  set `SNOWPASS_STATE_DIR` to a temp dir so `~/.snowpass` is never touched.
- Transport integration tests use loopback listeners and fake ServiceNow responses.

## Conventions

- ESM, NodeNext: imports use `.js` extensions; path aliases `@utils/ @services/ @tools/
  @auth/ @config/ @server/` (resolved by tsc-alias).
- Tool names snake_case; files camelCase; no `any` where avoidable; tabs.
- Never hardcode credentials or internal ServiceNow endpoints. This repo is headed for
  open source: no references to internal instances, extensions, or tooling.
