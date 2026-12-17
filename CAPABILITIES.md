# ServiceNow MCP Server Capabilities

This document provides detailed information about the capabilities of the ServiceNow MCP Server, including available tools, prompts, and resources that can be used to interact with ServiceNow instances through the Model Context Protocol (MCP). The server has 59 tools in 10 toolsets; the [tools reference](https://yadav-prakhar.github.io/servicenow-mcp/tools.html) lists every parameter.

## Table of Contents

- [Authentication](#authentication)
- [Per-Instance Routing](#per-instance-routing-instanceurl)
- [Toolset Configuration](#toolset-configuration)
- [Tools](#tools)
  - [Instance Tools](#instance-tools)
  - [Table Tools](#table-tools)
  - [Security Tools](#security-tools)
  - [Script Include Tools](#script-include-tools)
  - [Attachment Tools](#attachment-tools)
  - [Application Tools](#application-tools)
  - [User Context Tools](#user-context-tools)
  - [Service Portal Tools](#service-portal-tools)
  - [Scripting Tools](#scripting-tools)
  - [Debugging Tools](#debugging-tools)
  - [Update Set Tools](#update-set-tools)
- [Prompts](#prompts)
- [Resources](#resources)

## Authentication

The ServiceNow MCP Server supports multiple authentication methods for connecting to ServiceNow instances:

| Method | Description | Environment Variables |
|--------|-------------|------------------------|
| **Basic Auth** | Username/password authentication | `SNC_USER`, `SNC_PASS` |
| **Token-based** | Token-based authentication with automatic token refresh | `SNC_USER`, `SNC_PASS`, `SNC_ACCESS_TOKEN` (optional) |
| **OAuth 2.0** | OAuth 2.0 password grant when `SNC_USER`/`SNC_PASS` are set, otherwise the client credentials grant | `SNC_CLIENT_ID`, `SNC_CLIENT_SECRET` (plus optional `SNC_USER`, `SNC_PASS`) |

Note: All methods also require `SNC_BASE_URL`. `SNC_BASE_URL` set without any of these credentials makes it a default instance served by its browser session (see below). There are no built-in credentials.

To use a specific authentication method, set the `SNC_AUTH_TYPE` environment variable to one of: `basic`, `token`, `oauth`.

### Authentication Implementation (for developers)

- Basic: [`src/auth/methods/BasicAuthProvider.ts`](src/auth/methods/BasicAuthProvider.ts)
- Token: [`src/auth/methods/TokenAuthProvider.ts`](src/auth/methods/TokenAuthProvider.ts)
- OAuth: [`src/auth/methods/OAuthProvider.ts`](src/auth/methods/OAuthProvider.ts)
- Factory: [`src/auth/AuthFactory.ts`](src/auth/AuthFactory.ts)
- Service: [`src/auth/AuthService.ts`](src/auth/AuthService.ts)
- Config & validation: [`src/config/index.ts`](src/config/index.ts)

### Browser-Captured Credentials

The `instance` toolset and the `instanceUrl` argument use credentials captured in your browser by the MCP Connector for ServiceNow browser extension. They are stored, encrypted, by the local companion (`servicenow-mcp companion`), which this server starts when needed; pair the extension once with `servicenow-mcp companion pair` or the `pair_browser_extension` tool.

| Method | Description | Environment Variables |
|--------|-------------|------------------------|
| **Browser-captured** | Per-instance session credentials served by the companion | `SNC_COMPANION_PORT` (optional, default `47600`) |

## Per-Instance Routing (`instanceUrl`)

Every tool that talks to an instance in the `table`, `security`, `attachment`, `application`, `script_include`, `service_portal`, `scripting`, `debugging` and `update_set` toolsets, plus `get_me`, `get_user` and `list_instances`, accepts an optional `instanceUrl` argument. When supplied, the call is routed to that ServiceNow instance instead of the one configured at startup via `SNC_BASE_URL`. `get_instance_info`, `reauthenticate_instance` and `search_instance_apps` require it, `compare_instance_data` takes `instanceUrlA` and `instanceUrlB`, and `validate_query` and `pair_browser_extension` take none.

| Behaviour | Detail |
|-----------|--------|
| Credential source | The companion of the MCP Connector for ServiceNow browser extension (default port `47600`), keyed by URL origin |
| Missing creds | Automatically opens `${instanceUrl}/login.do?sysparm_url=/snmcp_capture` and polls up to 180s |
| Cache | 5-minute positive cache per URL; concurrent calls share a single auth tab |
| 401 handling | Bounded auto-retry: a newer credential generation is used if one exists, otherwise the refused generation is recorded as rejected and one browser re-authentication supplies the retry. A refused retry tombstones that generation and fails with `credential_rejected` instead of opening a second browser tab. Max one retry, one browser tab. |
| Fallback | When `instanceUrl` is omitted, falls back to startup-configured `SNC_BASE_URL` + `SNC_AUTH_TYPE`. With no credentials set, `SNC_BASE_URL` is served by its browser session exactly as if the call had named it. `SNC_BASE_URL` is optional: without it the call fails with an error asking for `instanceUrl` |

**Prerequisite:** The MCP Connector for ServiceNow browser extension must be installed and paired with the companion (default port `47600`, configurable via `SNC_COMPANION_PORT`; servicenow-mcp starts the companion automatically unless `SNC_COMPANION_AUTOSTART=false`).

## Toolset Configuration

The ServiceNow MCP Server supports config-driven tool group management via the `SNC_TOOLSETS` environment variable. This allows you to control which tool groups are enabled without modifying code.

### `SNC_TOOLSETS` Environment Variable

Set `SNC_TOOLSETS` to a comma-separated list of toolset IDs or special values to control which tools are available.

#### Special Values

| Value | Description | Toolsets Enabled |
|-------|-------------|------------------|
| `default` | Default-enabled toolsets (used when `SNC_TOOLSETS` is not set) | All toolsets |
| `dev` | All development toolsets | `table`, `security`, `attachment`, `application`, `script_include`, `service_portal` |
| `all` | Every available toolset | All toolsets |

#### Available Toolset IDs

| Toolset ID | Description |
|------------|-------------|
| `table` | Table CRUD operations and metadata |
| `security` | ACLs and security information |
| `attachment` | File upload and attachment metadata |
| `application` | App creation and template operations |
| `script_include` | Script include creation with templates |
| `instance` | Instance auth & discovery (requires the MCP Connector for ServiceNow browser extension) |
| `service_portal` | Service Portal widgets, pages, and layout management |
| `scripting` | Execute background scripts via sys.scripts.do |
| `debugging` | System logs, transaction timings, ECC queue, email log, scheduled jobs |
| `update_set` | Update set selection, creation, completion and preview |

#### Examples

```bash
# Default — every default-enabled toolset (same as not setting the variable)
SNC_TOOLSETS=default

# Development tools only
SNC_TOOLSETS=dev

# Dev tools + instance auth & discovery
SNC_TOOLSETS=dev,instance

# Everything enabled
SNC_TOOLSETS=all

# Only specific toolsets
SNC_TOOLSETS=table,security,instance
```

## Tools

The ServiceNow MCP Server provides various tools that enable AI models to interact with ServiceNow instances. These tools are organized into categories based on their functionality.

### Instance Tools

Instance tools report on the instances known to the companion credential store and drive the explicit browser-auth flow that captures credentials for them.

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `list_instances` | List only origins stored in the companion schema-v3 credential store, with exact `instanceUrl`, `credentialPresent`, historical `lastVerification`, and `lastCapturedAt` fields. One bulk request powers both unfiltered and origin-filtered calls; recovery-needed entries sort first. Peek-only: no browser or ServiceNow contact — stored history, not a live check | Checking which credentials are stored, when they were captured, and what the last observed 2xx/401 outcome was | [`src/tools/instance/list_instances.ts`](src/tools/instance/list_instances.ts) |
| `get_instance_info` | Live connection check plus "what is this instance?" in ONE round-trip: a single batched `sys_properties` query returns `instanceName`, `instanceId`, `buildDate`, `buildTag`, `instanceType`, `schedulers`, `instanceDomain`, `helpVersion`, plus `upgradeState`/`upgradeStateNote` derived by comparing `glide.war` against `glide.war.assigned` (`in-sync` \| `mismatch` \| `partial` \| `unknown`). Values are verbatim — nothing is parsed or inferred. Preflight reads the one schema-v3 bulk route — no fan-out, no browser, no instance contact; a missing origin and a rejection tombstone each get a state-specific hint. Credential state lives in `list_instances` | Learning what platform/release an instance runs before advising on it | [`src/tools/instance/getInstanceInfo.ts`](src/tools/instance/getInstanceInfo.ts) |
| `search_instance_apps` | Search BOTH extension tables — `v_plugin` (plugins) and `sys_scope` (application scopes) — in ONE call with a case-insensitive name match; every result is tagged `type`/`id`/`name`/`version`/`active`. Preflight reads the one schema-v3 bulk route — no fan-out, no browser, no instance contact; a missing origin and a rejection tombstone each get a state-specific hint | Finding the plugin AND the app for a capability in a single round | [`src/tools/instance/searchInstanceApps.ts`](src/tools/instance/searchInstanceApps.ts) |
| `compare_instance_data` | Compare the same table/query across two named instances using `onlyInA`, `onlyInB`, and per-field `old`/`new` changes; `match_by` defaults to `sys_id`, and counts remain complete when rows are size-guarded | Detecting config drift between dev and prod or comparing two arbitrary tables | [`src/tools/instance/compareInstanceData.ts`](src/tools/instance/compareInstanceData.ts) |
| `pair_browser_extension` | Start pairing the MCP Connector extension from the chat: returns a one-time code (`<port>-XXXX-XXXX-XXXX`, valid 5 minutes) to paste into the extension popup. Talks only to the local companion; optional `label` names the pairing | "Pair my browser" without leaving the chat | [`src/tools/instance/pairBrowserExtension.ts`](src/tools/instance/pairBrowserExtension.ts) |
| `reauthenticate_instance` | Re-authenticates ONE named instance for generic tools on demand: opens its `/login.do?sysparm_url=/snmcp_capture` page, waits up to 45s for the capture, and reports `reauthenticated` / `not_observed` plus `credentialsChanged` (false = the same browser session was re-captured) | "Reauthenticate to dev12345" | [`src/tools/instance/reauthenticateInstance.ts`](src/tools/instance/reauthenticateInstance.ts) |
| `get_me` | Get the currently logged-in user's details from any authenticated instance | Identifying who the AI assistant is working with | [`src/tools/instance/getMe.ts`](src/tools/instance/getMe.ts) |
| `get_user` | Search for users by partial name (LIKE) with an optional exact `email` filter, on any authenticated instance | Finding a colleague's details by partial name | [`src/tools/instance/getUser.ts`](src/tools/instance/getUser.ts) |

### Table Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Table tools allow you to interact with ServiceNow tables, retrieve records, access field information, and create tables and fields.

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_table_metadata` | Retrieve metadata for all columns of a table | Inspecting all field definitions quickly | [`src/tools/table/getTableMetadata.ts`](src/tools/table/getTableMetadata.ts) |
| `get_table_structure_from_data` | Infer a table's structure (field names and value types) by sampling its records | Understanding the shape of a table's data quickly | [`src/tools/table/getTableStructure.ts`](src/tools/table/getTableStructure.ts) |
| `get_table_fields` | Get detailed field information including types and attributes | Exploring available fields in a table | [`src/tools/table/getTableFields.ts`](src/tools/table/getTableFields.ts) |
| `get_table_data` | Get multiple records from a table with optional query filters, supporting canonical pagination & ordering (`offset`/`limit` default 0/20, max 100 clamped with a note, `order_by`/`order_dir`) and returning `{records, meta}` | Retrieving a list of incidents or users | [`src/tools/table/getTableData.ts`](src/tools/table/getTableData.ts) |
| `get_table_record` | Fetch a single record by sys_id or name field; optional `fields` limits the columns returned | Looking up specific incident or user details | [`src/tools/table/getTableRecord.ts`](src/tools/table/getTableRecord.ts) |
| `get_table_record_count` | Get the total number of records in a table | Understanding data volume in tables | [`src/tools/table/getTableRecordCount.ts`](src/tools/table/getTableRecordCount.ts) |
| `create_table_record` | Create a new record in a table | Adding new incidents or users | [`src/tools/table/createTableRecord.ts`](src/tools/table/createTableRecord.ts) |
| `update_table_record` | Update an existing record in a table | Modifying existing records | [`src/tools/table/updateTableRecord.ts`](src/tools/table/updateTableRecord.ts) |
| `create_table` | Create a ServiceNow table by writing directly to sys_db_object with optional initial columns | Creating custom tables with fields outside the App Creator workflow | [`src/tools/table/createTable.ts`](src/tools/table/createTable.ts) |
| `create_field` | Create a field on a ServiceNow table by writing directly to sys_dictionary with optional choice records | Adding fields to existing tables independently | [`src/tools/table/createField.ts`](src/tools/table/createField.ts) |
| `get_mandatory_fields` | List the fields a table requires before a write, reporting dictionary-mandatory and data-policy-mandatory fields separately (`applies_when` shows the policy condition) | Building a complete create/update payload before sending it | [`src/tools/table/getMandatoryFields.ts`](src/tools/table/getMandatoryFields.ts) |
| `validate_query` | Check an encoded query for the mistakes that silently return nothing or the wrong rows (SQL-style `AND`/`OR`, `ORDER BY`, stray carets, unbalanced parentheses) and return corrected queries; never contacts the instance | Catching a broken filter before it reaches ServiceNow | [`src/tools/table/validateQuery.ts`](src/tools/table/validateQuery.ts) |
| `delete_table_record` | Delete a record from a ServiceNow table by sys_id | Removing an incorrect or obsolete record | [`src/tools/table/deleteTableRecord.ts`](src/tools/table/deleteTableRecord.ts) |
| `delete_table_records` | Delete multiple records from a ServiceNow table in one call | Bulk cleanup of obsolete records by sys_id | [`src/tools/table/deleteTableRecord.ts`](src/tools/table/deleteTableRecord.ts) |

The mutating tools in this section (`create_table_record`, `update_table_record`, `delete_table_record`, `delete_table_records`) accept an optional `dry_run` argument that writes nothing: create returns the target table and payload, update returns a per-field diff against the current record, `delete_table_record` returns the record that would be deleted, and `delete_table_records` returns the count and `sys_id`s.

### Security Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Security tools provide access to security-related information for ServiceNow tables.

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_table_acls` | Get Access Control List information for a table | Understanding access permissions | [`src/tools/security/getTableAcls.ts`](src/tools/security/getTableAcls.ts) |
| `get_security_info` | Get comprehensive security details for a table | Detailed security analysis of table access | [`src/tools/security/getSecurityInfo.ts`](src/tools/security/getSecurityInfo.ts) |
| `create_table_acl` | Create an Access Control List (ACL) entry for a ServiceNow table | Adding custom ACL rules for table operations | [`src/tools/security/createTableAcl.ts`](src/tools/security/createTableAcl.ts) |

### Script Include Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Script include tools enable the creation and management of server-side scripts in ServiceNow.

| Tool Name | Description | Parameters | Example Use Case | Implementation |
|-----------|-------------|------------|------------------|----------------|
| `create_script_include` | Create a new script include in ServiceNow | `name`, `script` (optional: without it a template is used, chosen through elicitation when the client supports it), `description` (optional), `active` (optional, default: true), `client_callable` (optional, default: false), `application_scope` (optional), `dry_run` (optional: preview the record and target update set) | Create script include with name "StationaryUtil", without any script | [`src/tools/script_include/createScriptInclude.ts`](src/tools/script_include/createScriptInclude.ts) |

### Attachment Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Attachment tools provide capabilities to manage file attachments on ServiceNow records, including uploading files and retrieving attachment metadata.

| Tool Name | Description | Parameters | Example Use Case | Implementation |
|-----------|-------------|------------|------------------|----------------|
| `upload_attachment` | Upload a single file attachment to a ServiceNow record | `tableName`, `recordSysId`, `fileName`, `fileContent` (base64) or `filePath`, `contentType` (optional) | Attaching a document to an incident or change record | [`src/tools/attachment/uploadAttachment.ts`](src/tools/attachment/uploadAttachment.ts) |
| `batch_upload_attachments` | Upload multiple file attachments to a ServiceNow record in a single operation | `tableName`, `recordSysId`, `files` (array of { `name`, `content` or `path`, `contentType` (optional) }) | Uploading multiple screenshots or documents to a record at once | [`src/tools/attachment/batchUploadAttachments.ts`](src/tools/attachment/batchUploadAttachments.ts) |
| `get_attachment_metadata` | Retrieve metadata about attachments from ServiceNow | `attachmentSysId` or (`tableName` + `recordSysId`), `includeDetails` (optional, default: true) | Viewing details about attachments without downloading the actual files | [`src/tools/attachment/getAttachmentMetadata.ts`](src/tools/attachment/getAttachmentMetadata.ts) |

### Application Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Application tools provide capabilities to create and manage ServiceNow applications using the Template API.

| Tool Name | Description | Parameters | Example Use Case | Implementation |
|-----------|-------------|------------|------------------|----------------|
| `create_application` | Create a scaffolded application using the ServiceNow Template API | `applicationName`, `templateSysId` (optional), `roles` (optional), `scope` (optional), `shortDescription` (optional) | Creating a new custom application with predefined roles and configuration | [`src/tools/application/createApplication.ts`](src/tools/application/createApplication.ts) |
| `get_template_status` | Check the status of a template execution in ServiceNow | `templateInstanceId` | Monitoring the progress of application creation or other template-based operations | [`src/tools/application/getTemplateStatus.ts`](src/tools/application/getTemplateStatus.ts) |
| `app_creator_table_operations` | Unified App Creator operations: create tables, add columns, add ACLs and create menu modules | `action` (`create_table`, `add_columns`, `add_acls` or `create_menu_modules`; the only required parameter), the app (`appName`, `appScope` or `appScopeSysId`), the action's payload (`create`, `addColumns`, `addAcls`, or `createMenuModulesParams` with optional `createMenuModules` and `menuModulesRoles`), optional `table`, `waitForCompletion`, `pollEveryMs`, `timeoutMs` | Programmatically create tables, add fields, configure ACLs and add navigation modules via App Creator API | [`src/tools/application/appCreatorTableOperations.ts`](src/tools/application/appCreatorTableOperations.ts) |
|  |  | Note: You can specify the application by `appName` (recommended), `appScope` (scope string), or `appScopeSysId` (legacy). The tool resolves the scope sys_id automatically. |  |  |

### User Context Tools

Identity tools (`get_me`, `get_user`) accept an optional `instanceUrl`
(omitted → default instance), work against any authenticated instance, and live
in the `instance` toolset.

| Tool Name | Description | Parameters | Example Use Case | Implementation |
|-----------|-------------|------------|------------------|----------------|
| `get_me` | Get the currently logged-in user's details | `instanceUrl` (optional), `include_management_chain` (optional, default: true) | Identifying who the AI assistant is working with | [`src/tools/instance/getMe.ts`](src/tools/instance/getMe.ts) |
| `get_user` | Search for users by partial name (LIKE) with an optional exact `email` filter | `instanceUrl` (optional), `name`, `email` (optional), `limit` (optional, default: 20), `fields` (optional), `offset` (optional, default: 0), `order_by` (optional), `order_dir` (optional, default: "asc"), `include_management_chain` (optional, default: true) | Finding a colleague's details by partial name | [`src/tools/instance/getUser.ts`](src/tools/instance/getUser.ts) |

> [!NOTE]
> The management chain is built by walking the standard `sys_user.manager` reference upward (up to 10 levels, stopping at a cycle or an unreadable manager) and is returned top-down as a structured array plus an ASCII tree. Set `include_management_chain: false` for minimal user details.

### Service Portal Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Service Portal tools provide capabilities to create and manage Service Portal widgets, pages, and page layouts in ServiceNow.

#### Widget Tools

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_sp_widgets` | List Service Portal widgets with optional filtering, pagination (offset, limit), and ordering (order_by, order_dir) | Browsing available widgets for a portal | [`src/tools/service_portal/getSpWidgets.ts`](src/tools/service_portal/getSpWidgets.ts) |
| `get_sp_widget` | Get a single Service Portal widget by sys_id or name | Retrieving widget details including HTML, CSS, and script | [`src/tools/service_portal/getSpWidget.ts`](src/tools/service_portal/getSpWidget.ts) |
| `create_sp_widget` | Create a new Service Portal widget | Building a custom widget with HTML template, CSS, and client/server scripts | [`src/tools/service_portal/createSpWidget.ts`](src/tools/service_portal/createSpWidget.ts) |
| `update_sp_widget` | Update an existing Service Portal widget | Modifying widget scripts or styling | [`src/tools/service_portal/updateSpWidget.ts`](src/tools/service_portal/updateSpWidget.ts) |
| `delete_sp_widget` | Delete a Service Portal widget | Removing an unused custom widget | [`src/tools/service_portal/deleteSpWidget.ts`](src/tools/service_portal/deleteSpWidget.ts) |

#### Page Tools

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_sp_pages` | List Service Portal pages with optional filtering, pagination (offset, limit), and ordering (order_by, order_dir) | Browsing pages in a portal | [`src/tools/service_portal/getSpPages.ts`](src/tools/service_portal/getSpPages.ts) |
| `get_sp_page` | Get a single Service Portal page by sys_id or ID | Retrieving page configuration and properties | [`src/tools/service_portal/getSpPage.ts`](src/tools/service_portal/getSpPage.ts) |
| `create_sp_page` | Create a new Service Portal page | Adding a new page to a portal | [`src/tools/service_portal/createSpPage.ts`](src/tools/service_portal/createSpPage.ts) |
| `update_sp_page` | Update an existing Service Portal page | Changing page title, CSS, or layout | [`src/tools/service_portal/updateSpPage.ts`](src/tools/service_portal/updateSpPage.ts) |
| `delete_sp_page` | Delete a Service Portal page | Removing an unused portal page | [`src/tools/service_portal/deleteSpPage.ts`](src/tools/service_portal/deleteSpPage.ts) |

#### Layout Tools

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_page_layout` | Get the layout of a Service Portal page including containers, rows, columns, and widget instances | Understanding the structure and widget placement on a page | [`src/tools/service_portal/getPageLayout.ts`](src/tools/service_portal/getPageLayout.ts) |
| `add_widget_to_page` | Add a widget instance to a Service Portal page | Placing a widget in a specific column and row on a page | [`src/tools/service_portal/addWidgetToPage.ts`](src/tools/service_portal/addWidgetToPage.ts) |
| `remove_widget_from_page` | Remove a widget instance from a Service Portal page | Removing a widget from a page layout | [`src/tools/service_portal/removeWidgetFromPage.ts`](src/tools/service_portal/removeWidgetFromPage.ts) |
| `update_widget_instance` | Update properties of a widget instance on a page | Changing widget instance options or configuration | [`src/tools/service_portal/updateWidgetInstance.ts`](src/tools/service_portal/updateWidgetInstance.ts) |
| `deactivate_widget_instance` | Deactivate a widget instance on a Service Portal page | Hiding a widget without removing it from the layout | [`src/tools/service_portal/deactivateWidgetInstance.ts`](src/tools/service_portal/deactivateWidgetInstance.ts) |

### Scripting Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Scripting tools let you execute server-side JavaScript directly on a ServiceNow instance via the Background Scripts endpoint (`sys.scripts.do`) — the programmatic equivalent of navigating to System Definition > Scripts - Background. A web session with admin privileges is required; the tool fails fast with an actionable error when none is available.

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `execute_background_script` | Execute server-side JavaScript on the instance via sys.scripts.do; output via `gs.print()`, optional application scope (default: global) | Running ad-hoc GlideRecord queries, bulk data fixes, or admin automation scripts and returning their output | [`src/tools/scripting/executeBackgroundScript.ts`](src/tools/scripting/executeBackgroundScript.ts) |

### Debugging Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Debugging tools read what the instance already records — no new instrumentation, no writes. Every tool is read-only, sits on the instance lane, and reuses the generic table service, so `{ records, meta }` pagination and the ~30KB size guard behave exactly as they do for `get_table_data`. Typed filters (`level`/`min_level`, `state`, `queue`, `overdue`, …) are validated before they are composed into an encoded query — a value containing `^` or `=` is rejected rather than allowed to corrupt or inject the query — while the raw `query` argument stays available as an escape hatch. Time windows are explicit: `since`, `until`, or `since_minutes`, and an `until`-only filter means an open-ended start rather than a look-back default.

| Tool Name | Description | Example Use Case | Implementation |
|-----------|-------------|------------------|----------------|
| `get_system_logs` | Read `syslog` entries with typed level filters (`level`, `min_level`), source and message matching, and a time window (default look-back 60 min) | Finding the exception behind a failing business rule or script include | [`src/tools/debugging/getSystemLogs.ts`](src/tools/debugging/getSystemLogs.ts) |
| `get_transaction_logs` | Read `syslog_transaction` entries with SQL/CPU thresholds (`min_sql_time_ms`, `min_cpu_time_ms`) and URL matching | Spotting slow transactions before they become a performance incident | [`src/tools/debugging/getTransactionLogs.ts`](src/tools/debugging/getTransactionLogs.ts) |
| `get_ecc_queue` | Read the `ecc_queue` table filtered by `queue`, `state`, `agent` and `topic`, optionally including payloads | Checking whether an outbound REST/SOAP message or a scheduled job actually ran | [`src/tools/debugging/getEccQueue.ts`](src/tools/debugging/getEccQueue.ts) |
| `get_email_log` | Read `sys_email` filtered by `state` and `type`, with subject matching and optional body inclusion | Confirming whether a notification was sent, skipped or stuck | [`src/tools/debugging/getEmailLog.ts`](src/tools/debugging/getEmailLog.ts) |
| `get_scheduled_jobs` | Read `sys_trigger` filtered by `state` and name, with an `overdue` filter for jobs whose next run is in the past | Finding a scheduled job that stopped firing or is queued behind another | [`src/tools/debugging/getScheduledJobs.ts`](src/tools/debugging/getScheduledJobs.ts) |

### Update Set Tools

> All tools in this section accept an optional `instanceUrl` parameter — see [Per-Instance Routing](#per-instance-routing-instanceurl).

Update set tools manage the record-capture context for metadata writes. The selection is a per-user preference (`sys_user_preference`), not the instance-wide default flag, so switching a set never moves another user. All six tools require the admin or import_admin role. `get_current_update_set`, `list_update_sets` and `preview_update_set` are read-only; `create_update_set`, `switch_update_set` and `complete_update_set` write, and are subject to the same write gates as every other mutating tool.

> [!NOTE]
> Metadata writes land in the update set of the credential session the request runs in — with browser-captured credentials, the session your browser extension stored — not the stored preference, so a write can land in a different set than `get_current_update_set` reports. Capturing still works from a fresh server process. Confirm where a change landed with `preview_update_set`.

| Tool Name | Description | Parameters | Example Use Case | Implementation |
|-----------|-------------|------------|------------------|----------------|
| `get_current_update_set` | Read the update set selected for the calling user and where the answer came from (`preference`, `default` or `none`) | — | Confirming writes will be captured before making changes | [`src/tools/update_set/getCurrentUpdateSet.ts`](src/tools/update_set/getCurrentUpdateSet.ts) |
| `list_update_sets` | List update sets on the instance, ordered by name, filtered by `state` and/or a raw encoded query | `state` (optional), `query` (optional), `limit` (optional) | Finding an in-progress set to switch to | [`src/tools/update_set/listUpdateSets.ts`](src/tools/update_set/listUpdateSets.ts) |
| `create_update_set` | Create an update set in the `in progress` state, optionally scoped to an application; the new set is not selected | `name`, `description` (optional), `application_scope` (optional) | Opening a set for a feature branch's changes | [`src/tools/update_set/createUpdateSet.ts`](src/tools/update_set/createUpdateSet.ts) |
| `switch_update_set` | Select an update set for the calling user by `sys_id` or exact name | `sys_id` or `name` | Pinning the user's selection before writing | [`src/tools/update_set/switchUpdateSet.ts`](src/tools/update_set/switchUpdateSet.ts) |
| `complete_update_set` | Mark an update set complete; an already-complete set is returned unchanged and nothing is written | `sys_id` | Closing a set once its changes are ready to move | [`src/tools/update_set/completeUpdateSet.ts`](src/tools/update_set/completeUpdateSet.ts) |
| `preview_update_set` | List the updates captured in a set with counts by action and target table (first 200 records) | `sys_id` | Reviewing what a set captured before promoting it | [`src/tools/update_set/previewUpdateSet.ts`](src/tools/update_set/previewUpdateSet.ts) |

## Prompts

The ServiceNow MCP Server provides the following prompts that can be used to enhance interactions with ServiceNow data:

| Prompt Name | Description | Parameters | Example Use Case | Implementation |
|-------------|-------------|------------|------------------|----------------|
| `arb_doc_generator` | Generates a table relationship diagram (mermaid ER diagram plus relationship table) for a set of ServiceNow tables | `table_names`: List of ServiceNow table names to analyze | Creating visual diagrams and documentation of table relationships for architecture reviews | MCP def: [`src/prompts/arb/index.ts`](src/prompts/arb/index.ts), content: [`src/prompts/arb/arbDocPrompt.ts`](src/prompts/arb/arbDocPrompt.ts) |
| `story_generator` | Generates story details for rm_story table in ServiceNow | `story_description`: Description of the development story | Creating user stories for rm_story | MCP def: [`src/prompts/story/index.ts`](src/prompts/story/index.ts), content: [`src/prompts/story/storyGenPrompt.ts`](src/prompts/story/storyGenPrompt.ts) |
| `session_timeout_one_day` | Guides an agent through setting the session-lifetime `sys_properties` to a target (default one day, 1440 minutes). For non-production instances only | `instance_url` (optional), `target_minutes` (default 1440), `apply` (default false, report only) | Aligning ServiceNow session timeouts to one day on a dev instance | MCP def: [`src/prompts/session_timeout/index.ts`](src/prompts/session_timeout/index.ts), content: [`src/prompts/session_timeout/sessionTimeoutPrompt.ts`](src/prompts/session_timeout/sessionTimeoutPrompt.ts) |

### Table Relationship Diagram Generator

The Table Relationship Diagram Generator prompt helps create comprehensive documentation that visualizes and describes relationships between ServiceNow tables. This is particularly useful for understanding complex table relationships in ServiceNow instances.

This prompt:
- Analyzes tables and their fields
- Identifies relationships between tables
- Generates visual diagrams using mermaid.js
- Creates tabular representations of relationships

> [!NOTE]  
> For best results, use the Table Relationship Diagram Generator in Claude Desktop app.

## Resources

The ServiceNow MCP Server provides the following resources that can be accessed by MCP clients:

| Resource URI | Description | Type | Example Use Case | Implementation |
|--------------|-------------|------|------------------|----------------|
| `prompt://servicenow-mcp/arb/doc_generator` | Table Relationship Diagram Generator Prompt | Text | Accessing the table relationship diagram prompt content in clients that don't support MCP prompts directly | [`src/resources/arb/prompts.ts`](src/resources/arb/prompts.ts) |
| `prompt://servicenow-mcp/story/story_generator` | Story Generator Prompt | Text | Accessing the story generator prompt content in clients that don't support MCP prompts directly | [`src/resources/story/prompts.ts`](src/resources/story/prompts.ts) |
