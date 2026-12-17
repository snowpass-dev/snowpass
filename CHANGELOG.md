# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

servicenow-mcp is an unofficial project. It is not affiliated with, endorsed by or sponsored by ServiceNow, Inc.

## [Unreleased]

## [1.0.0] - 2026-12-17

First public release.

### Added

- **59 tools in 10 toolsets**, enabled with `SNC_TOOLSETS` (`all`, `dev` or a comma-separated list):
  - `table`: read, count, create, update and delete records; table metadata, fields and mandatory fields; create tables and fields; offline encoded-query validation.
  - `security`: ACL listing and creation, security information for a table.
  - `attachment`: upload single and batched attachments, read attachment metadata.
  - `application`: create scoped applications and work with App Creator tables and templates.
  - `script_include`: create script includes from templates.
  - `instance`: stored-instance listing, a live connection check with build and upgrade state, re-authentication, browser extension pairing (`pair_browser_extension`), current user and user lookup, plugin and scope search, and data comparison between instances. Every tool that talks to an instance takes an `instanceUrl`, so one server works with many instances.
  - `service_portal`: pages, widgets, layouts and widget instances.
  - `scripting`: background scripts, guarded by `SNC_SCRIPTING_ENABLED` and the write policy.
  - `debugging`: system, transaction and email logs, ECC queue and scheduled jobs.
  - `update_set`: list, create, switch, preview and complete update sets.
- **Transports**: stdio (default) and MCP Streamable HTTP (`SNC_MCP_TRANSPORT=http`), loopback by default. HTTP always requires a bearer token: on loopback one is generated into `http.token` in the state directory unless `SNC_MCP_HTTP_AUTH_TOKEN` is set, and a non-loopback bind requires the variable.
- **Configuration**: environment variables, plus an optional `.env` in the user config directory (`~/.config/servicenow-mcp/.env`, Windows `%APPDATA%\servicenow-mcp\.env`) or at `SNC_ENV_FILE`. Only `SNC_*` and `LOG_LEVEL` are read from it, and a `.env` in the working directory is never read.
- **Authentication**: basic, token and OAuth for a default instance (`SNC_BASE_URL`), or the default instance's browser session when no credentials are set, plus browser sign-in for any number of instances through the companion and extension below.
- **Companion**: a local process (`servicenow-mcp companion ...`) that is the only writer of the credential store. It listens on 127.0.0.1 only and checks Host and Origin headers. Requests are HMAC-signed, every answer carries a proof, and secrets travel sealed, so no token crosses the socket. It pairs with the browser extension through a 12-character single-use code, and keeps at most 5 pairings. The store, pairings included, is encrypted with AES-256-GCM; the key lives in the OS keychain where available, with a 0600 key file fallback. A key that cannot be produced stops startup instead of discarding the store. It can be registered to start at login on macOS and Linux, and experimentally on Windows.
- **MCP Connector for ServiceNow**: a Manifest V3 Chrome extension that hands the session you are already signed in with (including SSO) to the companion, so no password is stored. It captures only when the MCP server asked for it, when you asked in its popup, or to refresh an instance you already connected.
- **CLI**: `servicenow-mcp [--transport stdio|http] [--host] [--port] [--path]`, `servicenow-mcp companion start|stop|restart|status|pair|unpair|install|uninstall|list|forget|rotate-key|reset`, and `servicenow-mcp doctor`.
- **Guardrails and audit**: `SNC_WRITE_ENABLED`, `SNC_SCRIPTING_ENABLED`, table and field denylists, write scope prefixes and a built-in credential-field denylist; mutating calls are recorded to a local JSONL audit log with field names and payload hashes, never values.
- **Distribution**: npm package `@py-element/servicenow-mcp`, Claude Code plugin and marketplace with `connect` and `servicenow-dev` skills, Claude Desktop bundle (`.mcpb`), MCP Registry entry `io.github.yadav-prakhar/servicenow-mcp`, multi-arch container image on GHCR, and the extension zip as a release asset.

[Unreleased]: https://github.com/yadav-prakhar/servicenow-mcp/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/yadav-prakhar/servicenow-mcp/releases/tag/v1.0.0
