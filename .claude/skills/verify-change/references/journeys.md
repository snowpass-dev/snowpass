# Journeys worth driving

One entry per user-facing path. Each states an **end state you can observe**, not a feeling. Drive the
ones your change touches; a proof that exercises one convenient entry point is incomplete when the
change touches several. Never weaken a journey to make it pass — a missing precondition is a failure
with a reason, recorded under Gotchas.

Add a journey when a defect escapes: the journey that would have caught it belongs here.

---

## 1. Table CRUD round trip

**Sub-features:** `create_table_record`, `get_table_record`, `update_table_record`,
`delete_table_record`, `get_table_data` (paged read), `get_table_fields`.

**How to get to it (user POV):** "create an incident with this short description", "read it back",
"change its state", "delete it".

**Driving it:** `call create_table_record --args '{"table":"…","data":{…}}'`, then
`call get_table_record --args '{"table":"…","sys_id":"…"}'`. Read back through a **second** call, not
the create response, so the tool is not confirming itself.

**End state that proves it:** the read returns the created record with the field values you sent, the
update is visible on a fresh read, and after the delete a read returns a not-found. Every record this
journey creates carries a `MCPVERIFY-<ts>` marker so a human can find anything you failed to clean up.

**Gotchas:** on a dev instance prefer a dedicated test table; never write work notes (`sys_journal_field`
is append-only). `sysparm_display_value` can make the same field read differently across calls — compare
field *values*, not their formatting.

---

## 2. Instance discovery and identity

**Sub-features:** `get_instance_info`, `list_instances`, `search_instance_apps`, `get_me`.

**How to get to it (user POV):** "is the MCP still connected to my instance?", "what build is that
instance?", "is this plugin installed?".

**Driving it:** `call get_instance_info --args '{"instanceUrl":"<origin>"}'`. `instanceUrl` is
**required** here (and on `search_instance_apps`); `get_me` works without it.

**End state that proves it:** real values come back — `instanceName`, `instanceId`, `buildDate` — and
`list_instances` afterwards shows a verification timestamp for that origin. Nulls plus a `hint` mean the
credential store holds nothing usable: that is a credential state, not a server failure.

**Gotchas:** a hibernating instance answers HTTP 200 with a wake-up page; report `unreachable`.
`get_instance_info` and `search_instance_apps` are peek-first: with no stored credentials they answer
with a `hint` and contact nothing — they never open a login window; action tools do.

---

## 3. Toolset gating

**Sub-features:** `SNOWPASS_TOOLSETS` selection, the disabled-toolset refusal message,
`SNOWPASS_WRITE_ENABLED=false` read-only mode.

**How to get to it (user POV):** "I only want the table tools", "don't let the agent write anything".

**Driving it:** launch with `SNOWPASS_TOOLSETS=table` and `tools` — the list must contain only that toolset.
Then `call create_table_record` and expect the refusal that names the toolset and how to enable it.
Repeat with `SNOWPASS_WRITE_ENABLED=false`: mutating tools disappear from `tools` and are refused if called
directly.

**End state that proves it:** the advertised tool list matches the policy, and the refusal message tells
the caller what to do. A tool that is hidden but still callable — or listed but refused — fails.

**Gotchas:** `browser` is a deprecated alias for the `instance` toolset. No tool currently requires MCP
sampling; if one is added, re-test the capability gate (listed only to clients that declare sampling).

---

## 4. Background script output fidelity

**Sub-features:** `execute_background_script`, the Scripts-index-page guard, scoped-app behaviour,
`get_system_logs`.

**How to get to it (user POV):** "run this script and show me what it printed".

**Driving it:** on a dev instance, `call execute_background_script --args '{"script":"gs.print(\"MCPVERIFY-<ts>\");"}'`
— and do it through `--instance` (the browser-credential path), because basic auth cannot reproduce the
credential-header defect that shipped.

**End state that proves it:** `success: true` **and** your marker present in `output`, with no
`These are maintenance scripts` / `[view] [run] upgrade.js` text. Assert the marker, not the whole
string: the response legitimately carries platform chatter (issue #208).

**Gotchas:** needs a web session (cookies), not a reused API session; admin role required. `gs.print` is
blocked in scoped apps — use `gs.info` and read `get_system_logs`. Never run this on a shared or
production instance.

---

## 5. Browser credential lifecycle

**Sub-features:** silent (headless) capture, the interactive login window,
`reauthenticate_instance`, `list_instances`, tombstones, the bounded 401 recovery.

**How to get to it (user POV):** "connect to my other instance", "my session expired", "switch accounts".

**Driving it:** call a generic tool with an `instanceUrl` the store has never seen — a login window must
open and the call must complete after a human finishes the login. Kill the server, start a fresh one,
and repeat the call: it must now succeed **silently** (headless re-capture from the persistent profile,
no window). `call list_instances` and confirm the origin appears with `credentialPresent: true` and a
verification timestamp after a successful call.

**End state that proves it:** one interactive login per profile, silent thereafter; a rejected
credential produces a tombstone that `list_instances` reports as rejected — not as missing — and the
action path answers `credential_tombstone` naming `reauthenticate_instance`, never a silent re-login;
`reauthenticate_instance` always opens a fresh window and recovers the origin.

**Gotchas:** peeks never open a browser; only action tools do. The capture browser uses its own profile
under `SNOWPASS_STATE_DIR` — the human's everyday browser session does not carry over, so the first login in
a fresh profile goes through the full SSO/IdP dance once. Secrets are memory-only; `instances.json`
holds metadata, so inspecting it is safe evidence.
