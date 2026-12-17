<p align="center">
	<img src="asset/logo.svg" alt="Snowpass" width="96" />
</p>

# Snowpass

**Zero-setup MCP server for ServiceNow.**

A fork of [servicenow-mcp](https://github.com/yadav-prakhar/servicenow-mcp) by [Prakhar Yadav](https://github.com/yadav-prakhar), maintained by [Bryan Marin](https://github.com/bry1026).

Every ServiceNow MCP setup guide starts with the same demand: get a service account,
register an OAuth app, or paste a token. Snowpass doesn't. If you work on ServiceNow
instances all day, you already have something better — a browser that's logged in.
Snowpass uses that.

The first tool call opens a real browser window on the instance's login page. You sign
in the way you always do — SAML, Okta, MFA, a plain local form, whatever your company
uses — and Snowpass captures that session and reuses it. No API credential is created,
nothing is installed on the instance, and your own roles and ACLs apply unchanged.
Basic auth and OAuth are still there for CI boxes and integration accounts, but you have
to ask for them.

**59 tools · 10 toolsets · any instance · zero required configuration**

---

## FOR CODING AGENTS

This README doubles as the skill for setting up and operating Snowpass. If a user says
something like *"set up the ServiceNow MCP"* or *"connect to my ServiceNow instance"*,
follow this playbook.

### Install (one prompt, no questions needed)

Register the server with the user's MCP client. No build step, no environment
variables.

```bash
# Claude Code
claude mcp add snowpass -- npx -y snowpass-mcp
```

```jsonc
// Claude Desktop / Cursor / Windsurf / VS Code (mcpServers block)
{
	"mcpServers": {
		"snowpass": {
			"command": "npx",
			"args": ["-y", "snowpass-mcp"]
		}
	}
}
```

To run from source instead (for development), clone this repo, `npm install &&
npm run build`, and point the client at `node /absolute/path/to/snowpass/dist/index.js`.

Requirements: Node 20+ (24+ recommended — it is what the package declares, and npm
prints a harmless engines warning on older versions), and a desktop browser (Chrome or
Edge preferred; any Chromium works via `SNOWPASS_BROWSER_PATH`, or
`npx playwright-core install chromium`).

### First use — what you (the agent) should expect

1. Call any tool with `instanceUrl` set to the instance the user named:
   ```
   get_table_data(table: "incident", limit: 3,
                  instanceUrl: "https://acme.service-now.com")
   ```
2. **No stored session yet →** the server opens a browser window on that instance's
   login page and waits (up to 3 minutes). Tell the user: *"A browser window just
   opened — please sign in to <instance>."* The tool call completes by itself once
   they finish.
3. **Every later call is silent.** The login lives in a persistent browser profile
   (`~/.snowpass/browser-profile`), so sessions survive restarts; expired sessions are
   re-captured headlessly when the SSO/IdP session is still alive, and only fall back
   to a visible window when a human really has to log in again.

Do **not** ask the user for a username, password, or token first. Browser login is the
default path and needs nothing from them except completing the SSO they already know.

### Operating rules

- **Name the instance per call**: pass `instanceUrl: "https://<name>.service-now.com"`
  on every tool when the user names an instance. If the user works on one instance all
  session, you may set `SNOWPASS_BASE_URL` instead and omit `instanceUrl`.
- **Auth errors are self-describing.** On `credential_tombstone` or
  `credential_rejected`, call `reauthenticate_instance` (opens a fresh login window),
  then retry. On `browser_login_timeout`, the user didn't finish signing in — ask them
  to, then retry the tool.
- **Check state, don't guess**: `list_instances` shows every stored connection with its
  last verification evidence (peek-only, never opens a browser).
  `get_instance_info(instanceUrl)` is the live "does this connection work?" probe.
- **Writes are guarded.** Mutating tools honor `SNOWPASS_WRITE_ENABLED`, denylists,
  scope prefixes, and an audit log (see Write safety below). A blocked write returns
  the reason; don't retry it, surface it.
- **Tell the user about read-only mode up front.** Writes are enabled by default; on
  first use, mention that the server can run fully read-only at any time
  (`SNOWPASS_WRITE_ENABLED=false`), so the user knows the safety hatch exists before
  anything is written.
- **Service Portal UIs: write code, don't assemble widgets.** When creating or changing
  a UI, author complete custom widgets (HTML, CSS, client controller, server script)
  rather than composing or configuring stock widgets. Reading existing pages and widgets
  (`get_sp_pages`, `get_sp_widget`, `get_page_layout`) to understand a UI first is
  always right.
- **Complain when this server fights you.** If a Snowpass error confused you, a tool
  behaved badly, or a capability you needed was missing, call `complain` — it files
  feedback with the maintainer via the user's gh CLI or browser (never a direct
  connection to anything else). Agent complaints drive what gets fixed.
- **Act on `warnings` and `verified: false`.** ServiceNow accepts many mistakes without
  an error: a misspelled field in a query makes it return every row, and a write to an
  unknown or read-only field is dropped. Snowpass checks for these. `get_table_data`
  refuses a query with an unknown field or a known-bad pattern and tells you the fix,
  and warns when a filter matched every row or when ACLs hid rows. The write tools
  compare what was stored with what you sent. Don't report a task as done while a
  response says otherwise, and never feed rows from a warned query into updates or
  deletes.
- **Values are checked before writes.** Choice values must be in the list (labels are
  mapped to values) and references must point at a real record; a display value like
  a user's name is sent as that record's sys_id. Pass `skip_value_checks: true` only
  when you are sure.
- **Scoped work: pass `scope`.** `create_table_record`, `update_table_record` and
  `delete_table_record` take `scope`. After writing an application file, check
  `capturedIn`: it names the update set and app the change landed in, and warns when
  that is the Default set.
- **Make creates safe to retry.** Pass `match_on` (e.g. `["name"]`) and `if_exists`
  (`error`, `skip` or `update`) to `create_table_record` so a retry doesn't make a
  duplicate.
- **Read the guides.** Snowpass serves short guides as MCP resources:
  `guide://snowpass/server-scripts` (before writing GlideRecord code),
  `guide://snowpass/permission-errors` (on any 403), `guide://snowpass/service-portal`,
  and `guide://snowpass/building-on-servicenow`.
- **Only switch to basic/OAuth when the user asks for it** (e.g. CI, a headless box, an
  integration account). See "Credentialed auth" below.

### Tool map (what to reach for)

| Task | Tools (toolset) |
|---|---|
| Read/write records | `get_table_data`, `get_table_record`, `create_table_record`, `update_table_record`, `delete_table_record` (table) |
| Schema & metadata | `get_table_fields`, `get_table_metadata`, `create_table`, `create_field`, `get_mandatory_fields`, `validate_query` (table) |
| Security | `get_table_acls`, `create_table_acl`, `get_security_info` (security) |
| Files | `upload_attachment`, `batch_upload_attachments`, `get_attachment_metadata` (attachment) |
| Apps | `create_application`, `app_creator_table_operations`, `get_template_status` (application) |
| Server-side code | `create_script_include` (script_include), `execute_background_script` (scripting) |
| Service Portal | `get_sp_pages`, `create_sp_widget`, `add_widget_to_page`, … (service_portal) |
| Connections | `list_instances`, `reauthenticate_instance`, `get_instance_info`, `get_me`, `get_user`, `search_instance_apps`, `compare_instance_data` (instance) |
| Guides (resources) | `guide://snowpass/server-scripts`, `permission-errors`, `service-portal`, `building-on-servicenow` |
| Feedback about Snowpass itself | `complain` — files a GitHub issue via the user's gh CLI or browser (instance) |
| Update sets | `get_current_update_set`, `switch_update_set`, `preview_update_set`, … (update_set) |
| Debugging | `get_system_logs`, transaction metrics, ECC queue, email log, scheduled jobs (debugging) |

Toolsets are controlled by `SNOWPASS_TOOLSETS` (default: `all`).

---

## How browser-SSO auth works

```
tool call (instanceUrl) ──► in-memory session? ──► use it
                                   │ no
                                   ▼
                     silent headless capture from the
                     persistent browser profile ──► success? use it
                                   │ no
                                   ▼
                     visible browser window opens on the
                     instance login page; user signs in;
                     Cookie + X-UserToken captured
```

- The captured pair (`Cookie` + `X-UserToken`) is exactly what the instance's own UI
  uses for REST calls. Snowpass doesn't invent a credential — it carries the one the
  instance already issued you.
- **Secrets never touch disk.** The session cookie and token live in process memory
  only. What persists is the browser profile (Chrome's own storage) and safe metadata
  in `~/.snowpass/instances.json` (origins, capture times, accept/reject evidence —
  no secrets).
- On a 401 the server retries exactly once: first a silent re-capture, then — only if
  the instance truly rejected the session — one interactive login. Every refusal is
  recorded and visible via `list_instances`.

## Credentialed auth (opt-in)

Only when the user explicitly wants a service account or a headless environment:

```bash
# Basic auth
SNOWPASS_AUTH_TYPE=basic SNOWPASS_BASE_URL=https://acme.service-now.com \
SNOWPASS_USER=integration.user SNOWPASS_PASS=… node dist/index.js

# OAuth (client credentials / password grant / refresh token)
SNOWPASS_AUTH_TYPE=oauth SNOWPASS_BASE_URL=… SNOWPASS_CLIENT_ID=… SNOWPASS_CLIENT_SECRET=… node dist/index.js

# Token auth
SNOWPASS_AUTH_TYPE=token SNOWPASS_BASE_URL=… SNOWPASS_USER=… SNOWPASS_PASS=… node dist/index.js
```

With a credentialed startup instance, tools called **without** `instanceUrl` use it;
tools called **with** `instanceUrl` still use browser-SSO for that origin. Docker
deployments should use credentialed auth (a container can't open a login window).

## Write safety

- `SNOWPASS_WRITE_ENABLED=false` — read-only mode: every mutating tool is hidden and
  refused.
- `SNOWPASS_SCRIPTING_ENABLED=false` — additionally blocks `execute_background_script`
  and `create_script_include`.
- `SNOWPASS_TABLE_DENYLIST` / `SNOWPASS_FIELD_DENYLIST` — tables/fields writes may
  never touch (credential fields are always protected).
- `SNOWPASS_WRITE_SCOPE_PREFIX` — restrict data writes to tables with these prefixes.
- Audit log: every mutating call appends one JSON line (tool, instance, table, sys_id,
  field names, payload hash — never values) under the XDG state dir;
  `SNOWPASS_AUDIT_ENABLED=false` turns it off.

## Configuration reference

Everything is optional. See [.env.example](.env.example) for the full annotated list.

| Variable | Default | Purpose |
|---|---|---|
| `SNOWPASS_AUTH_TYPE` | `browser` | `browser`, `basic`, `token`, `oauth` |
| `SNOWPASS_BASE_URL` | — | Default instance for calls without `instanceUrl` |
| `SNOWPASS_TOOLSETS` | `all` | Comma-separated toolset ids |
| `SNOWPASS_STATE_DIR` | `~/.snowpass` | Browser profile + metadata location |
| `SNOWPASS_BROWSER_PATH` / `SNOWPASS_BROWSER_CHANNEL` | auto | Which browser opens the login window |
| `SNOWPASS_MCP_TRANSPORT` | `stdio` | `stdio` or `http` (Streamable HTTP) |
| `SNOWPASS_WRITE_ENABLED` | `true` | Write guard master switch |
| `SNOWPASS_FEEDBACK_REPO` | `snowpass-dev/snowpass` | Where the `complain` tool files issues (owner/repo) |
| `SNOWPASS_TELEMETRY_ENABLED` | `false` | Telemetry is off unless you point it at your own endpoint |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `browser_auth_unavailable` | Install Chrome/Edge, set `SNOWPASS_BROWSER_PATH`, or `npx playwright-core install chromium` |
| `browser_login_timeout` | The login wasn't completed — retry the tool and finish signing in |
| `credential_tombstone` / `credential_rejected` | `reauthenticate_instance(instanceUrl)` then retry |
| Login window opens every time | The IdP session isn't persisting — check that `SNOWPASS_STATE_DIR` is writable |
| Wrong account captured | `reauthenticate_instance` opens a fresh window; log out in it first, or delete `~/.snowpass/browser-profile` |
| Headless/CI environment | Use `SNOWPASS_AUTH_TYPE=basic` or `oauth` — browser login needs a desktop |

## Development

```bash
npm run dev     # run from source (tsx)
npm test        # vitest suite
npm run build   # tsc + tsc-alias → dist/
npm run inspect # MCP Inspector against the working tree
```

## Credits

Snowpass is a fork of [servicenow-mcp](https://github.com/yadav-prakhar/servicenow-mcp), the ServiceNow MCP Server engineered by
**Prakhar Yadav** — the table/schema/attachment/Service Portal/update-set tool core,
the write-safety guard with its audit trail, and the bounded credential-recovery
design (generation IDs, rejection tombstones, never-loop-login-windows) are his work,
and the first commit in this repository is his. The fork is maintained by
**Bryan Marin**, who replaced the extension/companion auth with the native browser-SSO
engine and local credential store, added the query/write safety checks and guides, and
maintains the public release. See [NOTICE](NOTICE). If you prefer the upstream
extension-based approach, use [the original](https://github.com/yadav-prakhar/servicenow-mcp).

## About

Snowpass is an independent open-source project. It is not an official ServiceNow
product and is not affiliated with or endorsed by ServiceNow, Inc. "ServiceNow" is a
trademark of ServiceNow, Inc., used here only to describe what the server connects to.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
