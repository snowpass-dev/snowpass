# Instance toolset

Connection management and discovery for ServiceNow instances. Every tool here is
origin-keyed: instances are addressed by `instanceUrl`
(`https://<name>.service-now.com`), and credentials come from the native browser-SSO
capture documented in [src/auth/README.md](../../auth/README.md).

## Tools

| Tool | Contacts the instance? | Purpose |
|---|---|---|
| `list_instances` | no (peek-only) | Every stored connection with `credentialPresent`, `lastCapturedAt` and the last accepted/rejected verification evidence. Recovery-needed entries sort first. Stored history, not a live check. |
| `get_instance_info` | yes (after a peek) | One-call "what is this instance?": name, id, build, type, schedulers, domain, upgrade state. The peek runs first — a missing or rejected credential returns a `hint` instead of opening a login. A successful call records accepted evidence. |
| `reauthenticate_instance` | opens a login window | Deliberate re-authentication: always opens the interactive browser login (any SSO/MFA/local flow), clears a tombstone, lets the user switch accounts. Use after `credential_tombstone` / `credential_rejected`. |
| `get_me` | yes | The authenticated user's own `sys_user` record. |
| `get_user` | yes | Look up another user by sys_id, user_name, email or name. |
| `search_instance_apps` | yes (after a peek) | One search across installed plugins (`v_plugin`) and application scopes (`sys_scope`). |
| `compare_instance_data` | yes (two instances) | Set-diff of records between two instances for one table/query. |

## Peek vs action

Status tools (`list_instances`, and the preflight inside `get_instance_info` /
`search_instance_apps`) read **safe metadata only** and never launch a browser. Only
action paths resolve credentials, which can trigger the capture flow: silent
(headless) when the persistent profile still holds a session, an interactive login
window otherwise. See [credentialPreflight.ts](credentialPreflight.ts) for the four
credential states (`missing_origin`, `rejected`, `unverified`, `verified`) and the
hints each one produces.

## Typical flows

First contact with an instance (nothing stored):

```
get_table_data(table: "incident", instanceUrl: "https://acme.service-now.com")
→ login window opens → user signs in → capture → results
```

Connection health check:

```
list_instances()                      # stored history, instant
get_instance_info(instanceUrl: ...)   # live probe; updates lastVerification
```

Recovery after the instance refused a session:

```
reauthenticate_instance(instanceUrl: ...)  # fresh login window
→ retry the original tool
```
