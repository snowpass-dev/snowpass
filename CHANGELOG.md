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
