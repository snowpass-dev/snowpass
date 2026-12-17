# Coding Standards

Rules learned the hard way. Each one exists because an agent or a human got it wrong once.

**Adding a rule:** when a review, a bug, or a retro turns up a mistake worth not repeating, add it here in the same shape: a checkable rule, then **Why** with the incident that taught it. Keep one rule per mistake. Architecture and wiring rules (tool registration, credential handling, `withAuthRetry`) live in the module READMEs, such as [src/auth/README.md](src/auth/README.md); don't copy them here.

## HTTP and ServiceNow responses

### Call JSON endpoints with `requestJson()`, not `request()` + `body.json()`

Inside a `withAuthRetry` callback, use `requestJson()` from [src/utils/jsonRequest.ts](src/utils/jsonRequest.ts) for any endpoint that must answer in JSON. It rejects redirects and non-JSON pages with `NonJsonResponseError` (`non_json_response`) and still passes 401 through to auth recovery.

**Why:** undici does not follow redirects, and services only rejected status `>= 400`. A hibernated instance's 302 to an HTML page reached `body.json()` and failed with `Unexpected token '<'`; a DELETE reported success. Services not yet migrated still use `request()`; convert them when you touch them.

### A 2xx/3xx status is not success; check the body type too

Don't report a write or delete as successful from the status code alone. The response must be the shape the API promises.

**Why:** same incident as above. The DELETE path treated a 302 as "not an error" and told the user the record was gone.

### Error messages carry metadata, never bodies

Errors surfaced to tools may include origin, status, media type, and a redirect's origin + path. Never include the response body, query strings, cookies, or headers.

**Why:** HTML error and login pages can echo session data and tokens back.

## ServiceNow names and data

### Verify every ServiceNow name against a live instance

Property names, table names, field names, and sys_property values must be confirmed against a real instance (the exact query your code emits) before shipping. Don't infer them from documentation, naming patterns, or memory.

**Why:** `get_instance_info` queried `glide.buildname` / `glide.buildtag` / `glide.builddate`, which don't exist (the real ones end in `.last`). `nameIN` is an exact match, so three fields were always null.

### Build test fixtures from a real response, not from the code under test

Copy fixture shapes and names from a captured instance response. A fixture written from the same assumptions as the implementation proves nothing.

**Why:** the `get_instance_info` tests used the same wrong property names as the code, so the suite checked made-up data and passed.

### When the data can't tell two cases apart, say so

If a signal is ambiguous, return the raw values plus a note naming the ambiguity. Don't pick one reading. Don't parse free-form ServiceNow strings with a regex that can misread them.

**Why:** `glide.war` vs `glide.war.assigned` can't distinguish "upgrade in flight" from "rolled back", so the note says that. The old `instanceFamily` regex would have read `patch5w39` as "Patch 5, hotfix 39".

## Transforms and logging

### Transform only the fields you mean to transform

A per-field transformer (URL resolution, link rewriting, date parsing) must pick fields by name, not run over every string in the record.

**Why:** a link resolver once ran every string field through `new URL()`. Plain values like `John Doe` threw and logged a stack trace on every table call.

### Expected fallbacks are tested, not noisy

When a test deliberately exercises a path that logs a warning, spy on the logger and assert the warning. Test output should have no unexplained stderr noise.

**Why:** that resolver's `Invalid URL` spam hid in test output for a long time because nobody asserted on it.
