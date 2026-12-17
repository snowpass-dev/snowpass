---
name: verify-change
description: >-
  Use when a change must be proven rather than asserted: before opening a PR,
  when the user asks "does it actually work", "verify this", "prove it", "check
  it against the instance", or when you are about to offer "all tests pass" as
  evidence. Drives the built server over MCP and leaves evidence behind.
argument-hint: What to verify (e.g., "the background-script output fix", "get_table_data against dev123456")
---

# Verify a change

The deliverable is a claim someone else can check without replaying your run: what you drove, what
came back, and where the proof lives. `npm test` passing is not that claim — thousands of mocked tests
once passed while `execute_background_script` was returning the Scripts index page as a script's output.

## Write the finish condition first

Before you touch code, write down the command that will fail if the change is wrong, and what it
prints when right. If you cannot name that command, you are not done planning. Then report one of
three states — **pass**, **fail**, **inconclusive** — never two. A check that could not run is
inconclusive; a skipped suite is not a pass.

## 0. Cheap gates, always

```bash
npx vitest run                                        # the mocked suite
npm run build                                         # tsc + tsc-alias
npx prettier --check $(git diff --name-only)
```

These tell you the code compiles and the mocks agree with themselves. They do not tell you the tool
works. Say which you ran; "tests pass" alone is a proxy.

## 1. Launch

Drive the packaged artifact, never a handler import.

```bash
npm run build && node dist/index.js        # what users install
npm run dev                                # tsx over src — a different artifact; say which you used
npm run inspect                            # interactive MCP Inspector; for a human, leaves no evidence
```

Always set `SNOWPASS_TELEMETRY_ENABLED=false`, a run-local `SNOWPASS_TELEMETRY_STATE_DIR`, and `LOG_LEVEL=error`
so a verification run does not write into the operator's real state directory. For a fully isolated
credential store, also point `SNOWPASS_STATE_DIR` at a run-local directory — but note that an isolated
store starts with no sessions, so the first instance call will open a login window.

## 2. Doctor

```bash
node .claude/skills/verify-change/scripts/mcp-probe.mjs doctor
```

Answers "is this instance worth driving?" in one call: Node version against `.nvmrc`, `dist`
present, `initialize` succeeds, the tool count matches the registry (58 today — recount with
`grep -r "= defineTool(" src/tools --include="*.ts" --exclude="*.test.ts" | wc -l` rather than
trusting this number), and every `inputSchema.type === "object"`. Ready means usable, not
"a process answered".

The probe takes its server env from a `~/.claude.json` MCP entry when one exists (`--entry <name>`),
and otherwise launches the server with **no env at all** — the zero-config browser-SSO default.

## 3. Drive

```bash
# a tool that needs no instance
node .claude/skills/verify-change/scripts/mcp-probe.mjs tools

# the browser-credential path, against a dev/demo instance the user named
node .claude/skills/verify-change/scripts/mcp-probe.mjs call get_instance_info \
  --args '{"instanceUrl":"https://dev123456.service-now.com"}'

# startup-configured target (SNOWPASS_BASE_URL / credentialed auth)
node .claude/skills/verify-change/scripts/mcp-probe.mjs call get_me --args '{}'
```

Rules that decide whether the run means anything:

- Talk MCP over stdio to a real `Client`. Importing the handler skips the input schema, the write
  guard, telemetry and the toolset gate — i.e. it skips the layers bugs live in.
- `--instance` / `instanceUrl` exercises the browser-credential path, which basic-auth runs cannot
  see: captured credentials are identity-only headers (`Cookie`, `X-UserToken`), and a header bug
  on that path once survived every basic-auth test.
- **The first call against an unstored origin opens a browser login window** and can take minutes
  (the probe allows 300s per call). Tell the human to complete the login; a silent, headless capture
  serves every later run.
- Prefer the user's path. If a journey needs a precondition the instance lacks, that is a **failure
  with a reason**, not a reason to weaken the journey.

## 4. Evidence

Each run writes `.verify/runs/<runId>/` (gitignored): `evidence.json` with every call, status, duration
and a truncated response, plus `transcript.jsonl` when you need the full frames.

- Capture the action **and** the resulting state — not just the last screen.
- Read back through an **independent path** where you can (a second tool, or a raw `GET /api/now/table/…`),
  because a tool confirming its own write proves nothing.
- Assert the marker you put in, not the whole payload: `execute_background_script` legitimately returns
  platform chatter alongside your output (issue #208).
- Never print a token, cookie, or header value. Header *names* are fine.
- For a fix, the proof is the failing-before / passing-after pair, or a deliberate break that makes the
  guard fire. A test you have never seen fail is a hypothesis.

## 5. Cleanup

- Kill only processes you started; never by name.
- Delete only records your run created, listed in `evidence.json`. A record a human must delete gets its
  number, sys_id and URL in your report.
- Evidence survives cleanup. A cleanup that eats the proof fails this step.

## 6. Live targets

| Target | Writes | How |
|---|---|---|
| Fake / loopback | free | preferred default; recorder asserts the request |
| Dev/demo instance the user named (e.g. `dev123456`) | allowed | prefer a dedicated test table; never work notes |
| **Shared or production instances** | **read-only, permanently** | reads, identity, recorded requests |

- **Never write to a shared or production instance** — not even "create a temporary record and delete
  it" — unless the human explicitly authorises a new record on a named table. Then: marker in a field a
  human will see, an exact list of fields you touched, and the number + URL in your report for them to
  delete. Never touch an existing record there, never `execute_background_script`, never a work-note tool.
- **Work notes are append-only** (`sys_journal_field`). Deleting the record does not remove what was
  appended, so a work-note test leaves permanent residue with a real author and timestamp.
- What a read-only target *can* prove without writing: the request the tool emits — path, query string,
  body, header names — plus a canned real response. That covers wrong table, wrong field name and wrong
  pagination, which is most of what goes wrong.

## 7. Gotchas that waste an hour

- **Hibernating instance:** answers HTTP 200 with a wake-up page. Looks like "server broken"; report it
  as `unreachable`, not as a failure of the change.
- **`get_instance_info` and `search_instance_apps` require `instanceUrl`**; `get_me` does not. A call
  without it returns `Invalid instanceUrl: "undefined"` — that is your mistake, not a defect.
- **First-call login window:** an unstored origin opens a browser login and waits. Headless/CI
  environments cannot complete it — use a pre-seeded `SNOWPASS_STATE_DIR` profile or credentialed auth there.
- **`credential_tombstone` is a state, not a crash:** the instance rejected the stored session and the
  design wants a deliberate `reauthenticate_instance`, never a silent re-login. Likewise
  `credential_rejected` after recovery means stop and report, not retry.
- **Background scripts** need a web session (cookies), not a reused API session. `gs.print` is blocked
  in scoped apps — use `gs.info` and read `get_system_logs`.
- **Coverage is not correspondence.** High branch coverage in `src/auth` still once shipped a header
  bug. The unverified thing was ServiceNow's actual behaviour, not the code paths.

## 8. Rules that make a check real

1. A check you have never seen fail is a hypothesis. Break it once, read the error, restore it, quote the error.
2. A skip is a state, not a pass — make it loud in the contexts that require it.
3. Before a cross-cutting change, enumerate the call sites and classify them. The list is the design; the
   diff is the easy part.
4. Bugs live at seams. Vary the *source* of inputs — auth path, credential origin, scope, instance — not just
   the happy path.
5. Independent review reads the code, not your summary. A reviewer handed only your narrative can only
   re-verify the narrative.
6. A fixture written beside the parser encodes the same misunderstanding twice. Record one real exchange
   and commit it.
7. The first live run of an area usually finds something. That is a measurement of the gap, not bad luck.
8. Apply all of the above to your own process: re-run instead of trusting a report, read the PR back from
   the server, and read the schema before filing what looks like a bug.

## 9. What this cannot prove

- Response shapes in branches no journey touches.
- CI: confirm workflows actually execute before calling "green CI" evidence.
- Anything on a read-only target beyond the requests you recorded.

Journeys worth driving, with their observable end states: [references/journeys.md](references/journeys.md).
