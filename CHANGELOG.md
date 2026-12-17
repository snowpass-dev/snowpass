# Changelog

## [0.1.0] — Unreleased

First public cut of Snowpass, building on the ServiceNow MCP Server originally created
by Prakhar Yadav (tool core, write-safety guard, credential-recovery design — see
[NOTICE](NOTICE)). This release adds native browser-SSO authentication, the local
credential store, and zero-configuration defaults on top of that foundation.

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

[0.1.0]: https://example.com/releases/0.1.0
