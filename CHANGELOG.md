# Changelog

## [Unreleased]

## [0.1.0] - 2026-12-17

First public cut of Snowpass, a fork of [servicenow-mcp](https://github.com/yadav-prakhar/servicenow-mcp)
v1.0.0 by Prakhar Yadav (tool core, write-safety guard, credential-recovery design —
see [NOTICE](NOTICE); his release is this repository's root commit). The fork adds
native browser-SSO authentication, the local credential store, and zero-configuration
defaults on top of that foundation.

### Added

- **Native browser-SSO authentication (default).** No service account, no OAuth app:
  the first tool call against an instance opens a real browser login window
  (playwright-core, persistent profile under `~/.snowpass/`), captures the
  session (`Cookie` + `X-UserToken`), and reuses it. Expired sessions re-capture
  headlessly; a visible window only opens when a human must log in again.
- Zero-config startup: `SNOWPASS_AUTH_TYPE=browser` is the default and requires no
  environment variables.
- `reauthenticate_instance` now drives the native login window directly.
- **Query checks in `get_table_data`.** Field names (including dot-walks) are checked
  against the table schema before the query runs, because ServiceNow drops a condition
  on an unknown field and returns every row. New lint rules: `ORDERBYDESC` written after
  the field (ignored, no sort), `%` inside an encoded `LIKE` (matched literally, finds
  nothing), unknown operators, and conditions after `^NQ` that only filter the last
  group. Failing queries are not run; `skip_query_checks` overrides.
- `get_table_data` responses carry `meta.total` and `warnings`: a filter that matched
  every row in the table, or fewer rows returned than the instance counted (ACL hiding).
- **Write verification.** `create_table_record` and `update_table_record` compare the
  stored record with what was sent and report dropped fields, values not stored as sent
  (read-only fields, business rules), and journal entries (`work_notes`, `comments`)
  missing from `sys_journal_field`.
- `create_table_record` `match_on` + `if_exists` (`error` / `skip` / `update`) for
  retry-safe creates; match fields are schema-checked so a typo cannot match every row.
- Permission errors (403, ACL exceptions) carry a short checklist: read-only roles,
  ACLs, cross-scope privileges.
- Guides served as MCP resources: `guide://snowpass/server-scripts`,
  `permission-errors`, `service-portal`, `building-on-servicenow`.
- **Stable paging.** Every list query ends with an `ORDERBYsys_id` tiebreaker.
  Measured live: paging 2,000 incidents ordered by `priority` returned 431 rows twice
  (and skipped 431); with the tiebreaker, every row once. Deep offsets carry a note
  recommending keyset paging.
- **Long queries.** List calls send `sysparm_suppress_pagination_header=true` (without
  it, a 6.5 KB query fails with a 400), and URLs over 8 KB are refused before sending
  with advice to split (the instance answers ~8.5 KB with an HTML 414).
- **Errors inside HTTP 200.** A Table API body with `error` and no `result` (a
  transaction cancelled after the status line was sent) is a failure, with advice to
  narrow the query. Timeout and rate-limit errors carry a next step.
- `getTableRecordCount` no longer sends `sysparm_count` (not a Table API parameter)
  and fails with `count_unavailable` instead of reporting 0 when X-Total-Count is
  missing.
- **Throttling.** Reads that get 429/503 are retried up to three times, honouring
  `Retry-After` (capped at 20 s) with exponential backoff and jitter. Writes are never
  retried automatically.
- **Session token rotation.** A 401 that reports `X-Is-Logged-In: true` with a new
  `X-UserToken-Response` is retried once with that token, with no browser. Response
  `Set-Cookie` values refresh held cookies in memory.
- **Choice and reference checks before writes.** Choice values not in the list are
  refused with the valid values (ServiceNow ignores them silently); exact labels are
  mapped to values. Reference sys_ids must exist (ServiceNow stores dangling ones);
  display values must match exactly one record and are sent as its sys_id.
  `skip_value_checks` overrides.
- **Scope and update sets.** `update_table_record` and `delete_table_record` accept
  `scope`. An unknown scope is refused instead of being ignored. Writes to application
  files report `capturedIn` (update set, state, app) and warn about the Default set,
  a closed set, or the wrong app.
- `delete_table_record` reads the record back (a business rule can abort a delete
  that reports success) and explains a 404 as "missing or not visible".
- **Attachments.** Uploads check that the target record exists (the API accepts files
  for missing records and even missing tables), compare the stored size with the bytes
  sent, and downloads that come back as an HTML scan/quarantine page are reported as
  errors.
- `complain` tool: agents file feedback about Snowpass as a GitHub issue through the
  user's `gh` CLI, a prefilled browser page, or returned text. Nothing is sent anywhere
  without the user's own tools.

### Changed

- Secrets are held in memory only; what persists on disk is the browser profile and
  safe metadata (`instances.json`: capture times, accept/reject evidence — no secrets).
- Telemetry is disabled by default and has no built-in endpoint or credentials.
- README rewritten as an agent-facing skill (one-prompt setup).

### Removed

- All instance-pinned toolsets and services that targeted specific internal
  systems, the browser-extension credential-store integration, internal
  telemetry endpoints, and internal release/process docs.

[Unreleased]: https://github.com/snowpass-dev/snowpass/compare/0.1.0...HEAD
[0.1.0]: https://github.com/snowpass-dev/snowpass/releases/tag/0.1.0
