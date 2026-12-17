# Instance Tools

This directory contains the `instance` toolset: peek-only discovery of instances known to the companion credential store, the explicit browser-auth flow that captures credentials for them, and the generic identity tools (`get_me`, `get_user`).

`reauthenticate_instance` re-authenticates one named instance on demand through the MCP Connector for ServiceNow browser extension, whose companion serves captured credentials (default port `9999`, configurable via `SNC_COMPANION_PORT`). `list_instances` reports on *any* instance in the store; `get_instance_info` reports what a named instance is in one batched `sys_properties` call; `search_instance_apps` searches both `v_plugin` and `sys_scope` on a named instance in one call; `compare_instance_data` compares a table/query across two named instances; `get_me` / `get_user` work against *any* authenticated instance via their optional `instanceUrl`.

## Tools

### `list_instances`

Enumerate the companion schema-v3 credential store and report stored credential presence plus the latest historical verification evidence. **Peek-only: makes one localhost metadata request, never opens a browser, and never contacts a ServiceNow instance** ([`src/auth/instanceCredentials.ts`](../../auth/instanceCredentials.ts)).

- **No argument** → every stored origin. Recovery-needed entries (credential-less/rejected) come first, then present-unverified entries, then present-verified entries. Newest observation time and `instanceUrl` provide deterministic tie-breaks.
- **With `instanceUrl`** → filters that same single bulk response in memory to one stored origin; it does not fan out into a per-instance request. An unknown stored origin returns an empty `instances` array.
- Per instance, the public schema contains exactly `instanceUrl`, `credentialPresent`, `lastVerification`, and `lastCapturedAt`. `lastVerification` is either `null` (not used since it was captured) or `{ result, observedAt, statusCode }`; accepted means a historical 2xx observation, while rejected means a confirmed 401 and no usable credentials. It is not a current-validity guarantee — `get_instance_info` / `get_me` are the live checks. `lastCapturedAt` is when the companion last stored the credential (identical re-captures included), or `null` when the companion does not report it.
- Only origins already present in the store are returned, so an empty store returns `{ instances: [] }`.
- Unreachable, malformed, or unsupported local servers return an explicit tool error with recovery/upgrade guidance rather than fallback or fabricated status.

```javascript
// Every stored origin, recovery-needed first
const { instances } = await list_instances();

// Filter the one bulk result to one stored origin
const { instances } = await list_instances({ instanceUrl: "https://dev12345.service-now.com" });
```

### `get_instance_info`

Cheap "what is this instance?" in **ONE round-trip**: a single batched `sys_properties` query (`nameINglide.buildname,glide.builddate,glide.buildtag,instance_name`) returns the instance name, instance family, build date, and build tag — plus auth info, so "can I reach this instance?" and "what is it?" are one call.

- Output order is fixed: `instanceName` → `instanceFamily` → `buildDate` → `buildTag` → `auth` (`{ credentialPresent, lastVerification }` — no source flag, no server time, no secret or generation ID).
- **Instance family** = release name from `glide.buildname` + the patch regex-extracted from `glide.buildtag`, e.g. `glide-australia-02-11-2026__patch5-07-20-2026` → `"Australia Patch 5"`; a tag without a patch yields the bare release name (`"Australia"`). Parsing lives in the pure helper [`instanceFamily.ts`](instanceFamily.ts).
- **Peek-only preflight**: the status comes from the same single schema-v3 bulk read `list_instances` uses (`GET /mcp/credentials/instances`, filtered in memory for this origin), so the tool makes exactly one localhost request and never fans out into a per-instance metadata call. It never opens a browser, never polls, and never contacts the instance during the check.
- **Four distinct credential states**, from the one bulk read: a **missing origin** (no stored entry) and a **rejection tombstone** (credentials removed, 401 evidence retained) each return the four info fields as `null` plus a `hint` naming the state and what to do next; a **present-unverified** and a **present-verified** generation both proceed to the `sys_properties` query, and `auth` distinguishes them by `lastVerification` being `null` versus an accepted observation. An unreadable, malformed, or unsupported local store is an explicit tool error, never fabricated status.
- `auth` is the snapshot read *before* the query. This call's own outcome is recorded in the store by the shared action path and is visible through `list_instances`; the tool does not re-read it.

```javascript
await get_instance_info({ instanceUrl: "https://dev12345.service-now.com" });
// { instanceName: "dev12345", instanceFamily: "Australia Patch 5",
//   buildDate: "02-11-2026", buildTag: "glide-australia-02-11-2026__patch5-07-20-2026",
//   auth: { credentialPresent: true,
//           lastVerification: { result: "accepted", observedAt: "2026-09-23T12:00:00.000Z", statusCode: 200 } } }
```

`instanceUrl` is **required** — unlike `list_instances`, this tool always targets one named instance.

### `search_instance_apps`

Search BOTH extension tables — `v_plugin` (plugins) and `sys_scope` (application scopes) — in **ONE call**: a single case-insensitive name match (`nameLIKE<query>`, ServiceNow's `LIKE` operator) runs against each table, so "find the plugin AND the app for X" never needs a second search round.

- **Result tagging**: every entry carries `type` (`"plugin"` | `"app"`), `id` (plugin id e.g. `com.snc.incident` / app scope e.g. `x_snc_itil_app`), `name`, `version` (null when the table/row carries none), and `active` (null when absent). Plugins come first, then apps; malformed rows are skipped rather than emitted partially.
- **Peek-only preflight**: the credential status comes from the same single schema-v3 bulk read `list_instances` uses (`GET /mcp/credentials/instances`, filtered in memory for this origin) — one localhost request, no per-instance fan-out, no browser tab, no polling, and no instance contact during the check.
- **Four distinct credential states**: a **missing origin** and a **rejection tombstone** (credentials removed, 401 evidence retained) each return `results: null` plus a `hint` that names which state stopped the search and what to do next; a **present-unverified** and a **present-verified** generation both proceed to the two table queries. An unreadable, malformed, or unsupported local store is an explicit tool error, never a fabricated "not authenticated".

```javascript
await search_instance_apps({ instanceUrl: "https://dev12345.service-now.com", query: "incident" });
// { query: "incident",
//   results: [
//     { type: "plugin", id: "com.snc.incident", name: "Incident Management", version: "1.0.0", active: true },
//     { type: "app", id: "x_snc_itil_app", name: "ITIL App", version: null, active: true }
//   ] }
```

`instanceUrl` and `query` are both **required** — this tool always targets one named instance.

### `compare_instance_data`

Compare the same table and query across two named instances using a set diff. Both fetches use the unified instance-credentials path. Records are matched by `sys_id` by default; set `match_by` to a natural key such as `name` or `number` when records were promoted and received fresh `sys_id`s.

- Response arrays are `onlyInA`, `onlyInB`, and `changed`; each changed record has a `key` and a `changes` map with `{ old, new }` for every differing field.
- `counts` is always calculated from the complete fetched diff, including when the shared ~30KB response size guard trims returned rows. `meta.notes` carries the re-query hint to select `fields` or use a smaller `limit`; `meta.sources.A` and `meta.sources.B` expose the per-instance fetched-page metadata.
- `fields` is optional; the service always adds `match_by` to the field selection so records can be matched. `offset` defaults to 0 and is sent to both instances through the shared pagination parameter builder.
- When `match_by` is a natural key, the instance-local `sys_id` is not reported as a changed field because fresh IDs are expected after promotion.
- Works with config tables such as `sys_properties` and arbitrary tables such as `incident` or `sys_user`.

```javascript
await compare_instance_data({
  instanceUrlA: "https://dev.service-now.com",
  instanceUrlB: "https://prod.service-now.com",
  table: "sys_properties",
  query: "nameLIKEworkflow",
  match_by: "name",
  fields: "name,value",
  limit: 50
});
// { onlyInA: [...], onlyInB: [...],
//   changed: [{ key: "...", changes: { value: { old: "...", new: "..." } } }],
//   counts: { onlyInA: 0, onlyInB: 1, changed: 2 }, meta: { ... } }
```

Both instance URLs and `table` are required. This is an action tool: it can use the normal authenticated request path and may trigger the existing browser authentication flow when credentials are missing.

### `reauthenticate_instance`

Re-authenticates one named instance for generic tools on demand — the answer to "reauthenticate to xyz". Opens `{instanceUrl}/login.do?sysparm_url=%2Fsnmcp_capture` (the same entry point the action path's browser flow uses), waits up to 45 seconds (under the 60-second request timeout many MCP clients apply) for the capture, and clears that origin's action cache so the next call reads the new generation.

- A capture is recognised from the bulk metadata only (no secret read; [`credentialRecapture.ts`](../../auth/credentialRecapture.ts)): `lastCapturedAt` moving forward, the entry appearing or leaving a tombstone, or its evidence resetting to `null` (a new generation). An identical re-capture on a companion without `lastCapturedAt` is indistinguishable from nothing and reports `not_observed`.

- Works for a stored, rejected (tombstoned), or never-stored origin.
- `status` is `reauthenticated` or `not_observed`, with `credentialsChanged`: `true` (new generation), `false` (the same browser session was re-captured — it cannot fix a session the instance refuses, so the message says to log out and retry), or `null` (the metadata cannot tell). Confirm acceptance with `get_instance_info`.
- The store is read before any tab opens; an unreachable store fails the call without a tab.
- Every URL opened in the browser passes `assertSafeBrowserUrl` ([`utils/browserUrl.ts`](../../utils/browserUrl.ts)); an origin with shell metacharacters is refused as an invalid `instanceUrl`.

```javascript
await reauthenticate_instance({ instanceUrl: "https://dev12345.service-now.com" });
```

### `get_me`

Get the currently logged-in user's details via `/api/now/ui/user/current_user` on any authenticated instance (default: the instance configured at startup via `SNC_BASE_URL`). Set `include_management_chain: false` for minimal user details (skips the `sys_user` enrichment query).

```javascript
await get_me();                                       // startup instance, management chain included
await get_me({ instanceUrl: "https://dev12345.service-now.com" });
await get_me({ include_management_chain: false });    // minimal details
```

### `get_user`

Search users by `name` (required — partial match via LIKE), with an optional exact `email` filter, on any authenticated instance. Supports `limit` (default 20, max 100), `offset`, `fields`, `order_by` / `order_dir`, and `include_management_chain`; responses use the canonical `{records, meta}` pagination contract.

```javascript
await get_user({ name: "jane" });
await get_user({ instanceUrl: "https://dev12345.service-now.com", email: "jane.doe@example.com", limit: 5 });
```

For the peek-vs-resolve split and 401 recovery, see [`src/auth/README.md`](../../auth/README.md).
