<div align="center">

<a href="https://yadav-prakhar.github.io/servicenow-mcp/"><img src="https://raw.githubusercontent.com/yadav-prakhar/servicenow-mcp/main/asset/repo-cover.png" alt="ServiceNow MCP" width="100%"></a>

[![npm](https://img.shields.io/npm/v/@py-element/servicenow-mcp?color=5274ff&label=npm)](https://www.npmjs.com/package/@py-element/servicenow-mcp)
[![CI](https://img.shields.io/github/actions/workflow/status/yadav-prakhar/servicenow-mcp/ci.yml?branch=main&label=CI)](https://github.com/yadav-prakhar/servicenow-mcp/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-b47ce8)](https://github.com/yadav-prakhar/servicenow-mcp/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A524.2-ff8a96)](https://nodejs.org/)

**[Website](https://yadav-prakhar.github.io/servicenow-mcp/)** · **[Install](https://yadav-prakhar.github.io/servicenow-mcp/install.html)** · **[Tools](https://yadav-prakhar.github.io/servicenow-mcp/tools.html)** · **[Configuration](https://yadav-prakhar.github.io/servicenow-mcp/configuration.html)** · **[Security](https://yadav-prakhar.github.io/servicenow-mcp/security.html)**

</div>

ServiceNow MCP is an open-source [Model Context Protocol](https://modelcontextprotocol.io/) server that lets AI assistants work with your ServiceNow instances. Claude Code, Claude Desktop, Cursor, VS Code, Windsurf (Devin Desktop) or any MCP client get 59 tools for records, schema, ACLs, Service Portal, update sets, background scripts and logs. Every tool that talks to an instance takes an `instanceUrl`, so one setup reaches any instance you can sign in to, using the session you already have in your browser. Write and scripting guardrails and a local audit log keep you in control.

> [!NOTE]
> **Unofficial.** ServiceNow MCP is an independent open-source project. It is not affiliated with or endorsed by ServiceNow, Inc. ServiceNow is a trademark of ServiceNow, Inc.

## Quick start

Requires Node.js 24.2 or newer. Every option runs the same npm package, `@py-element/servicenow-mcp`.

**Claude Code plugin**, inside Claude Code:

```text
/plugin marketplace add yadav-prakhar/servicenow-mcp
/plugin install servicenow-mcp@servicenow-mcp
```

Turn on auto-update for the `servicenow-mcp` marketplace in `/plugin` → Marketplaces to stay current.

**Claude Code CLI:**

```sh
claude mcp add --scope user servicenow -- npx -y @py-element/servicenow-mcp@latest
```

**Claude Desktop:** open the `.mcpb` bundle from the [latest release](https://github.com/yadav-prakhar/servicenow-mcp/releases/latest), or use the JSON below in `claude_desktop_config.json`.

**Cursor, Windsurf and other clients** (Cursor: `~/.cursor/mcp.json`; Windsurf, now Devin Desktop: `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows, or `devin mcp add -s user servicenow -- npx -y @py-element/servicenow-mcp@latest`; the old `~/.codeium/windsurf/mcp_config.json` is still read):

```json
{
  "mcpServers": {
    "servicenow": {
      "command": "npx",
      "args": ["-y", "@py-element/servicenow-mcp@latest"]
    }
  }
}
```

**VS Code:**

```sh
code --add-mcp '{"name":"servicenow","type":"stdio","command":"npx","args":["-y","@py-element/servicenow-mcp@latest"]}'
```

**Streamable HTTP:**

```sh
npx -y @py-element/servicenow-mcp@latest --transport http --port 3000
# then point your client at http://127.0.0.1:3000/mcp
```

Every request needs `Authorization: Bearer <token>`. On loopback the server creates the token once in `~/.local/state/servicenow-mcp/http.token` (Windows: `%LOCALAPPDATA%\servicenow-mcp\http.token`; mode 0600 on macOS and Linux) and prints that path at startup. Read it with `cat` (PowerShell: `Get-Content "$env:LOCALAPPDATA\servicenow-mcp\http.token"`) and pass it in your client config, for example:

```sh
claude mcp add --transport http servicenow http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $(cat ~/.local/state/servicenow-mcp/http.token)"
```

JSON configs such as Cursor's take `"url": "http://127.0.0.1:3000/mcp"` and `"headers": {"Authorization": "Bearer <token>"}`. Binding a non-loopback host requires your own token of at least 32 characters in `SNC_MCP_HTTP_AUTH_TOKEN`.

**Docker** (basic, token or OAuth credentials only; a container cannot use browser sessions):

```sh
docker run -i --rm -e SNC_BASE_URL=https://acme.service-now.com \
  -e SNC_AUTH_TYPE=basic -e SNC_USER -e SNC_PASS \
  ghcr.io/yadav-prakhar/servicenow-mcp:latest
```

The image is public on GHCR, for `linux/amd64` and `linux/arm64`, so `docker pull` needs no login. If a pull is denied, the package has not been made public yet; please [open an issue](https://github.com/yadav-prakhar/servicenow-mcp/issues).

See the [installation guide](https://yadav-prakhar.github.io/servicenow-mcp/install.html) for config file locations, env-var variants and how each method updates.

## Connect your instances

**Any number of instances, with your browser session.** Install the **MCP Connector for ServiceNow** Chrome extension and pair it with the local companion:

1. Download the extension zip from the [latest release](https://github.com/yadav-prakhar/servicenow-mcp/releases/latest), unzip it, open `chrome://extensions`, turn on Developer mode and click **Load unpacked**. (A Chrome Web Store listing is coming soon.)
2. Run `npx -y @py-element/servicenow-mcp@latest companion pair` and paste the printed code (such as `47600-K7QF-M2XD-9WRT`) into the extension popup.
3. Optional: `npx -y @py-element/servicenow-mcp@latest companion install` starts the companion at login.

Now pass `instanceUrl` in any tool call. If there is no session yet, the server opens the instance's sign-in page; you sign in as usual (SSO and MFA included), the extension hands the session to the companion on `127.0.0.1`, and the call continues. The extension only captures when the server asked for it, when you asked for it in the popup, or to refresh an instance you already connected. Sessions are stored encrypted with AES-256-GCM, with the key in your OS keychain or a `0600` key file. [Companion and extension guide](https://yadav-prakhar.github.io/servicenow-mcp/extension.html)

**One default instance.** Calls without `instanceUrl` go to `SNC_BASE_URL`. With credentials:

```sh
SNC_BASE_URL=https://acme.service-now.com
SNC_AUTH_TYPE=basic        # basic, token or oauth
SNC_USER=your.user
SNC_PASS=your-password
# OAuth: SNC_CLIENT_ID and SNC_CLIENT_SECRET
```

Without any credentials, `SNC_BASE_URL` uses the browser session the extension stored for it.

## Toolsets

All toolsets are enabled by default. Choose with `SNC_TOOLSETS`, for example `SNC_TOOLSETS=table,security,debugging`.

| Toolset | Tools | Covers |
| --- | ---: | --- |
| `table` | 14 | Query, count, create, update and delete records; table metadata; create tables and fields; mandatory fields; query linting |
| `security` | 3 | Read ACLs and table security; create ACLs |
| `attachment` | 3 | Upload files to records; attachment metadata |
| `application` | 3 | Scaffold scoped apps and their tables, columns, ACLs and menus (App Creator) |
| `script_include` | 1 | Create script includes from templates |
| `instance` | 8 | Stored sessions, live connection check, re-authentication, extension pairing, users, plugin and scope search, cross-instance diff |
| `service_portal` | 15 | Widgets, pages, page layouts and widget instances |
| `scripting` | 1 | Run background scripts, optionally scoped or as another user |
| `debugging` | 5 | System logs, transaction timings, ECC queue, email log, scheduled jobs |
| `update_set` | 6 | Current, list, create, switch, complete and preview update sets |

The server also ships prompts (`arb_doc_generator`, `story_generator`, `session_timeout_one_day`), exposed as resources for clients without prompt support. Full list with parameters: [tools reference](https://yadav-prakhar.github.io/servicenow-mcp/tools.html).

## Configuration

Everything is set with environment variables: in your client's MCP config, your shell, or a `.env` file at `~/.config/servicenow-mcp/.env` (Windows: `%APPDATA%\servicenow-mcp\.env`; or the file in `SNC_ENV_FILE`). A `.env` in the current folder is never read, so an untrusted project cannot reconfigure the server. Only `SNC_*` and `LOG_LEVEL` lines apply, and the real environment wins. The most used:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SNC_BASE_URL`, `SNC_AUTH_TYPE`, `SNC_USER`, `SNC_PASS`, `SNC_CLIENT_ID`, `SNC_CLIENT_SECRET` | | Default instance and its credentials |
| `SNC_TOOLSETS` | all | Toolsets to enable |
| `SNC_WRITE_ENABLED` | `true` | `false` hides and refuses every tool that changes data |
| `SNC_SCRIPTING_ENABLED` | `true` | `false` turns off background scripts and script include creation |
| `SNC_TABLE_DENYLIST`, `SNC_FIELD_DENYLIST`, `SNC_WRITE_SCOPE_PREFIX` | | Block tables and fields; confine writes to table prefixes |
| `SNC_AUDIT_ENABLED`, `SNC_AUDIT_LOG` | `true`, XDG state dir | JSONL audit log of write calls |
| `SNC_MCP_TRANSPORT`, `SNC_MCP_HTTP_HOST`, `SNC_MCP_HTTP_PORT`, `SNC_MCP_HTTP_PATH`, `SNC_MCP_HTTP_AUTH_TOKEN` | `stdio`, `127.0.0.1`, `3000`, `/mcp`, generated on loopback | Transport |
| `SNC_COMPANION_PORT` | `47600` | Companion port |
| `SNC_BROWSER` | system default | Browser that opens sign-in pages |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

All variables, including the companion's key and storage settings: [configuration reference](https://yadav-prakhar.github.io/servicenow-mcp/configuration.html). Something not working? Run `npx -y @py-element/servicenow-mcp@latest doctor` and see [troubleshooting](https://yadav-prakhar.github.io/servicenow-mcp/troubleshooting.html).

## Security

- The assistant acts as a real ServiceNow user, so instance ACLs and roles always apply.
- Every write passes the write and scripting switches before it runs, and record and schema writes also pass the table, field and scope checks ([which tools](https://yadav-prakhar.github.io/servicenow-mcp/security.html#guardrail-reach)). Password fields are always blocked. Record writes and script include creation support `dry_run`.
- Each write call, including refusals and dry runs, is appended to a local JSONL audit log with tool, table, field names and a payload hash. Field values are never logged.
- The companion binds `127.0.0.1` only and checks the Host header. Every request (except the health check and pairing completion) is HMAC-signed, every answer carries a proof, and session secrets travel sealed, so no token crosses the socket and a program squatting on the port learns nothing. It pins the paired extension's origin and encrypts the store at rest. The extension and the server have separate secrets: the extension can store sessions but never read them.
- The HTTP transport binds loopback by default, always requires a bearer token, and validates Host and Origin.
- Not protected against: malware running as your user, and prompt injection in data the assistant reads.

Read the [security model](https://yadav-prakhar.github.io/servicenow-mcp/security.html). Report vulnerabilities privately through [GitHub security advisories](https://github.com/yadav-prakhar/servicenow-mcp/security/advisories/new).

## Development

```sh
git clone https://github.com/yadav-prakhar/servicenow-mcp.git
cd servicenow-mcp
npm install --include=dev
npm run build
npm test                               # server and extension tests (vitest)
npm run test:extension                 # extension tests only
npm run format:check
npm run dev                            # run from source with tsx
npm run inspect                        # open the MCP Inspector
npm run site:build                     # regenerate docs/ from scripts/site/
```

`--include=dev` matters if your shell exports `NODE_ENV=production`. The extension in `extension/` has no build step. The website in `docs/` is generated: edit `scripts/site/fragments/` and run `npm run site:build`.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](https://github.com/yadav-prakhar/servicenow-mcp/blob/main/CONTRIBUTING.md) and [CODING_STANDARDS.md](https://github.com/yadav-prakhar/servicenow-mcp/blob/main/CODING_STANDARDS.md) first. For ideas and questions, use [Discussions](https://github.com/yadav-prakhar/servicenow-mcp/discussions).

## License

[Apache-2.0](https://github.com/yadav-prakhar/servicenow-mcp/blob/main/LICENSE) © Prakhar Yadav

ServiceNow MCP is not affiliated with or endorsed by ServiceNow, Inc. ServiceNow is a trademark of ServiceNow, Inc.
