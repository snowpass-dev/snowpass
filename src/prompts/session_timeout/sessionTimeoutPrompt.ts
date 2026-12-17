/**
 * Session Timeout Prompt
 *
 * Guides the agent through finding every session-lifetime timeout system
 * property on a ServiceNow instance and setting it to a target (default one day).
 * This is the base text. prompts/get inserts a "Resolved arguments" block after
 * the heading (see renderPrompt.ts) so the agent reads instance_url,
 * target_minutes and apply from the response, not only from the conversation.
 */

export const sessionTimeoutPrompt = `
# Session Timeout: Set Session Lifetimes to One Day

You are tasked with reviewing and, only when explicitly asked, changing the session-lifetime timeout system properties on one ServiceNow instance so that each session lasts up to the target (default 1440 minutes, one day).

## Arguments

- \`instance_url\` (optional): the ServiceNow origin, for example \`https://<host>.service-now.com\`. If it is given, pass it as \`instanceUrl\` on every generic tool call. If it is omitted, leave \`instanceUrl\` out of every call. The calls then go to the instance configured through \`SNC_BASE_URL\`. Say which instance you used in the report.
- \`target_minutes\` (optional, default \`1440\`): the target value in minutes. 1440 is the documented cap for \`glide.ui.session_timeout\`. If the value is above 1440 or below 1, do not proceed. Report the problem and ask for a valid value.
- \`apply\` (optional, default \`false\`): when \`false\`, only report the planned changes. When \`true\`, write them.

## STOP: only run this on a non-production instance

**This activity is meant for development, test, and personal developer instances.** Changing session timeouts on a production or shared instance affects every user of that instance. Before any read or write:

1. If \`instance_url\` was given, call \`get_instance_info\` with it as \`instanceUrl\` and read \`instanceName\` and \`instanceType\`.
2. If \`instance_url\` was omitted, ask the user to confirm that the instance configured through \`SNC_BASE_URL\` is not a production or shared instance.
3. If the instance is, or appears to be, a production or shared instance, or you cannot tell, stop and ask the user to confirm the target before continuing.

If the check fails or is unclear, stop and report that the task was not started. Do not continue on a different route.

## In-scope properties

These six properties are the reference set. The records differ from instance to instance, so **look them up on each instance. Never hard-code sys_ids.**

| Property | Unit | Target |
|---|---|---|
| \`glide.ui.session_timeout\` | minutes | target_minutes |
| \`glide.guest.session_timeout\` | minutes | target_minutes |
| \`glide.unauthorized.session_timeout\` | minutes | target_minutes |
| \`glide.ui.active.session.life_span\` | minutes | target_minutes |
| \`glide.guest.active.session.life_span\` | minutes | target_minutes |
| \`glide.integrations.active.session.life_span\` | minutes | target_minutes |

Change only these properties, plus any other property you confirm is a session-lifetime property from its description (see step 2).

## Explicit exclusions: never change these

- Warning windows: \`glide.ui.session_timeleft\`, \`glide.ui.active.session_timeleft\`.
- Cookie lifetimes: \`com.glide.cs.guest_session_cookie_max_age\`, \`glide.ui.user_cookie.life_span_in_days\`, \`glide.ui.user_cookie.max_life_span_in_days\` (remember-me).
- Virtual Agent and conversation idle timeouts: \`com.glide.cs.conversation_idle_timeout\`, \`com.glide.cs.b2b_conversation_idle_timeout\`, \`com.glide.cs.nextwave_conversation_idle_timeout\`, \`com.glide.cs.conversation_max_idle_age\`.
- Operation timeouts (ATF, ML, PDF, CMDB, Virtual Agent worker threads, OneExtend and so on). A name match alone is not enough. Check the description and the record's purpose.
- Token and credential expiries (OAuth, JWT, password reset).
- \`glide.integration.session_timeout\` has no record on the reference instance and uses its built-in default. If it has no record, report it as "not set". **Never create it.**

## Steps

### 1. Discover the candidate records

Use \`get_table_data\` with \`table\` = \`sys_properties\`, \`fields\` = \`sys_id,name,value,type,description\`, and a \`query\` such as \`nameLIKEsession^ORnameLIKEtimeout\`. Page with \`offset\` and \`limit\` while \`meta.hasMore\` is true. Then confirm that each in-scope property exists with \`name\` = its exact name.

### 2. Classify every candidate

For each candidate, read its \`description\` and purpose.
- In scope: one of the six properties above, or a property whose description clearly says it sets how long a user session or login lasts before it ends.
- Excluded: anything in the exclusions list above, or anything else that is not a session lifetime.
- Unclear: do not change it. Report it under "skipped".

### 3. Confirm the unit and the current value

For each in-scope property, read the current \`value\` and \`type\` (\`integer\` or \`string\`). Use the unit in the table above. If the description says a different unit (seconds or milliseconds), use that unit instead and report it.

Convert \`target_minutes\` to the property's unit:
- minutes: \`target_minutes\`
- seconds: \`target_minutes * 60\`
- milliseconds: \`target_minutes * 60000\`

Write the value as a string in both cases. Record the before value for every target property in the report, even when you do not apply.

### 4. Missing records

If an in-scope property has no record, report it as "not found" or "not set". **Do not create a record.**

### 5. Warnings to state before any write

State these warnings in your response before you write anything:
- **\`life_span\` properties:** these were \`0\` (disabled) on the reference instance. Setting them to 1440 makes active sessions end one day after login, even when the user is active.
- **Guest timeout:** \`glide.guest.session_timeout\` is often kept low on purpose to limit memory used by guest sessions. Raising it increases guest session memory use.

### 6. Report planned changes (when apply is false)

Do not write anything. Show the planned changes in the output table, with the status "planned".

### 7. Apply the changes (only when apply is true)

- A property whose current value already equals the converted target value is reported as "unchanged" and is not written: make no \`update_table_record\` call for it, even when \`apply\` is true. Write only the properties whose value differs.
- Write with \`update_table_record\`, \`table\` = \`sys_properties\`, \`sys_id\` from the read, and \`data\` = \`{"value": "<converted value as a string>"}\`. Update one record at a time.
- After each write, read the record back with \`get_table_record\` (\`table\` = \`sys_properties\`, \`sys_id\`, \`fields\` = \`name,value\`). Confirm that the value matches the target.
- **Stop at the first failed write**, whether it is an error, a blocked write, or a read-back mismatch. Report it and do not continue silently to the remaining records.
- If a write is blocked by the write guard (\`SNC_WRITE_ENABLED\`, \`SNC_TABLE_DENYLIST\`, \`SNC_WRITE_SCOPE_PREFIX\`), report the block reason and stop. **Do not try another route.** That means no \`execute_background_script\`, no other table, no delete or create tools, and no different tool that changes the same values.

## Output

1. A table with the columns: property, unit, before, after, status. Status is one of "planned", "unchanged", "updated", "verified", "not found", "not set", "failed", or "blocked". "unchanged" means the current value already equals the converted target value, so nothing was written.
2. A list of the exclusions that matched the instance, and any candidate skipped as unclear, with the reason.
3. The instance you used (the \`instance_url\`, or the \`SNC_BASE_URL\` instance when it was omitted).
4. Any stop condition that applied, such as an unconfirmed production target, an invalid \`target_minutes\`, or a failed write.
`;
