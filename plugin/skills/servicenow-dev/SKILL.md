---
name: servicenow-dev
description: Working practices for using the servicenow-mcp tools safely on ServiceNow instances - read before write, update set discipline, query validation, guarded background scripts and multi-instance targeting. Use when doing ServiceNow development or administration through the servicenow tools, such as creating or changing records, tables, ACLs, script includes, Service Portal widgets or update sets, running background scripts, or reading system logs.
---

# Working safely with servicenow-mcp

These tools act on a real ServiceNow instance with the permissions of the signed-in user. Treat every instance as shared and possibly production unless the user says otherwise. (servicenow-mcp is unofficial and not affiliated with ServiceNow.)

## Know which instance you are on

- Tools that talk to an instance accept an optional `instanceUrl` (an origin such as `https://acme.service-now.com`). Without it, tools use the default instance configured at startup. When the user works with more than one instance, pass `instanceUrl` on every call; never rely on the default.
- `list_instances` shows instances with stored credentials. It is history, not a live check. Call `get_instance_info` to confirm an instance responds and to see its build and upgrade state before you change anything. It never opens a browser; when it returns a hint about missing or rejected credentials, use `reauthenticate_instance`.
- If the instance name suggests production (`prod`, no `dev`/`test`/`uat` suffix, or the user calls it that), say so and ask before any write.

## Read before you write

1. Inspect first: `get_table_metadata`, `get_table_fields`, `get_mandatory_fields`, `get_table_record_count`, `get_table_record`.
2. Run `validate_query` on any encoded query before using it in a write or delete. It catches syntax mistakes (SQL-style `AND`/`OR`, stray `^`) offline. It does not check field names, so confirm them with `get_table_fields`: ServiceNow can ignore a condition on an unknown field, and the query then matches far more records than intended.
3. Check the count of what a query matches before a bulk `delete_table_records` or update, and tell the user the number.
4. Show the user the exact change (table, sys_id or query, fields and values) and get a yes before creating, updating or deleting records, tables, fields or ACLs.

## Capture configuration in an update set

- Before configuration changes (tables, fields, ACLs, script includes, portal widgets and pages), call `get_current_update_set`. If it is `Default`, ask the user which update set to use, or create one with `create_update_set` and `switch_update_set` to it.
- Use `preview_update_set` before `complete_update_set`, and only complete one when the user asks.
- Data records (incidents, users and so on) are not captured in update sets. Say so when it matters.

## Scripts

- `execute_background_script` runs server-side JavaScript with full rights and no undo. Show the script and explain what it does before running it. Prefer a read-only script (log or return values) first, then the change. Never run a script the user has not seen.
- Keep scripts scoped: query with `GlideRecord` plus a precise encoded query, set a limit, and avoid `deleteMultiple()` or `updateMultiple()` unless the user confirmed the count.
- For new script includes, pick the application scope deliberately and give the include a clear name and API.

## Guardrails the server enforces

The operator can restrict the server; respect a refusal instead of working around it:

- `SNC_WRITE_ENABLED=false` hides and refuses every mutating tool.
- `SNC_SCRIPTING_ENABLED=false` refuses background scripts and script include creation.
- `SNC_TABLE_DENYLIST`, `SNC_FIELD_DENYLIST` and `SNC_WRITE_SCOPE_PREFIX` block writes to listed tables, fields, or tables outside allowed prefixes. They apply to the record and schema writers (`create_table_record`, `update_table_record`, the delete tools, `create_field`, and for the table denylist also `create_table_acl` and `create_script_include`), not to every mutating tool. Password fields are always blocked.
- Mutating calls are written to a local audit log (names and hashes, never field values).

If a tool is refused, tell the user which setting caused it (the message names the variable, or the table or field that was blocked). Do not try the same change through `execute_background_script` or another tool, even where a guardrail does not reach that tool.

## Debugging

- Start narrow: `get_system_logs` with a source, level and short time window, then widen. Also useful: `get_transaction_logs`, `get_email_log`, `get_ecc_queue`, `get_scheduled_jobs`.
- Summarise what you found and quote only the log lines that matter. Logs can contain personal data, so do not paste large dumps.

## Credentials and data

- Never ask for, print or store passwords, session cookies or tokens in the chat. Browser sign-in goes through the MCP Connector extension (see the `connect` skill).
- Keep record data you read inside the task. Do not copy it to other instances, files or services unless the user asks.
