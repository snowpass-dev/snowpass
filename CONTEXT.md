# CONTEXT.md — domain terms

Shared vocabulary for this repository. Code comments and docs use these terms exactly.

- **Browser-SSO capture** — the default auth: a playwright-core-driven browser with a
  persistent profile (`~/.snowpass/browser-profile`) logs in to an instance, and
  the server reads the session's `Cookie` + `X-UserToken` (`g_ck`) pair. *Silent*
  capture is headless and only succeeds when the profile already holds a live session;
  *interactive* capture opens a visible window for a human login.
- **Instance origin** — the `https://host` origin that keys every credential entry.
  Tools address instances by origin via the optional `instanceUrl` argument.
- **Credential generation** — an opaque ID minted per capture. Retry logic compares
  generations, never secret values.
- **Verification evidence** — the recorded outcome of using a generation (`accepted`
  2xx / `rejected` 401, with a timestamp). Persisted as safe metadata in
  `~/.snowpass/instances.json`; secrets are never written to disk.
- **Tombstone** — what a rejection leaves behind: the secret is cleared, the rejection
  evidence stays visible (`list_instances`), and the action path surfaces
  `credential_tombstone` instead of silently re-capturing.
- **Peek vs action** — peeks (`list_instances`, `peekStoredInstanceStatus`,
  `peekInstanceCredentials`) never launch a browser; only action paths
  (`resolveInstanceContext`, 401 recovery, `reauthenticate_instance`) may.
- **Bounded 401 recovery** — on a 401, `withAuthRetry` tries one silent re-capture
  (retry only if the generation changed), else records the rejection and runs one
  interactive login; a second 401 is terminal (`credential_rejected`, classed `stale`
  or `fresh_capture`). At most one retry and one login window per action.
- **Startup instance** — `SNOWPASS_BASE_URL`, used by calls without `instanceUrl`. With
  `SNOWPASS_AUTH_TYPE=browser` it goes through the same capture store; with
  basic/token/oauth it uses `AuthService` and no recovery wrapper.
- **Write guard** — the dispatch-time policy over mutating tools
  (`SNOWPASS_WRITE_ENABLED`, scripting gate, table/field denylists, scope prefixes) plus
  the JSONL audit trail (names and hashes, never values).
- **Toolset** — a named group of tools (10 total), enabled via `SNOWPASS_TOOLSETS`
  (default `all`).
