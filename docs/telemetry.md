# MCP Server Telemetry

Optional usage telemetry for Snowpass. **Disabled by default**: the
server never phones home. It only sends anything when BOTH `SNOWPASS_TELEMETRY_ENABLED=true`
and `SNOWPASS_MCP_TELEMETRY_URL` point at an endpoint you operate.

---

## What is collected (when you enable it)

### Tool invocation counts (primary signal)

Every tool call is recorded with a tool name and a low-cardinality context key. The
context key captures the *type* of object being acted on — not the specific record or
query content.

| Tool category | Context key captured | Example |
|---|---|---|
| `table/*`, `security/*` | `args.table` (`create_table` uses `args.name`) | `incident`, `sys_user` |
| `attachment/*` | `args.tableName` | `incident` |
| `service_portal/*` — widget ops | `"widget"` | — |
| `service_portal/*` — page ops | `"page"` | — |
| `service_portal/*` — layout/instance | `"widget_instance"` | — |
| `application/*` | `"app"` | — |
| `instance/*` | `"instance"`; authentication/recovery uses `"auth"` | — |
| `script_include/*` | `"script_include"` | — |
| user context (`get_me`, `get_user`) | `"user"` | — |
| `scripting/*` | `"background_script"` | — |
| `update_set/*`, `debugging/*` | fixed per-tool keys | — |

Context key values taken from user arguments (table names) are sanitised: only
`[a-z][a-z0-9_]{0,79}` is accepted; anything else is replaced with `"_"`.

### Installation snapshot

Server version, auth type, enabled toolsets, client name/version (e.g. "Claude Code"),
installation ID (a random UUID generated locally), and a user identity derived from
`git config user.email` or the OS username.

## What is never collected

Record contents, query strings, field values, credentials, cookies, tokens, instance
data, or full instance URLs (only the first hostname label of the configured startup
instance is kept, e.g. `myinstance`).

## Persistence and delivery

Counts are buffered under the XDG state dir (`~/.local/state/snowpass/telemetry/`,
override with `SNOWPASS_TELEMETRY_STATE_DIR`), written atomically, and pushed at most hourly
(`SNOWPASS_MCP_TELEMETRY_FLUSH_MS` to change) to `SNOWPASS_MCP_TELEMETRY_URL` with the optional
basic-auth pair `SNOWPASS_MCP_TELEMETRY_USER` / `SNOWPASS_MCP_TELEMETRY_PASS`. The endpoint must
be HTTPS (localhost excepted). Delivery failures never affect tool calls.

## Opting out

Telemetry is already off unless you configured it. To turn it off again, unset
`SNOWPASS_TELEMETRY_ENABLED` or set it to anything but `true`.
