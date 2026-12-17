# App Creator Table Operations — Prompt Cheatsheet

This guide shows natural-language prompts that will invoke the unified MCP tool `app_creator_table_operations` for:

- create_table
- add_columns
- add_acls

Conventions used below:
- Replace values in <angle_brackets> with your own.
- Use role names (preferred) or role sys_ids for ACLs.
- Include or omit “wait for completion” depending on whether you want polling (only for create_table and add_columns).

---

## Quick Prompts (One-liners)

For clarity, quick prompts are categorized below:

- Application Creation — Quick Prompts
- Table Creation — Quick Prompts
- Add Columns — Quick Prompts
- ACLs — Quick Prompts
- End-to-End — Quick Sequence

### Application Creation — Quick Prompts

```plaintext
Create an application named "Library Management" with default roles.
```

```plaintext
Create a scoped application called "Library Management" with roles admin and user. Set short description to "Library application".
```

```plaintext
Create a global application named "Library Management" with roles admin and user and short description "Library app (global)".
```

```plaintext
Create an app named <App Name> with roles <role1, role2, ...>. Scope: scoped. Use the standard application template.
```

### Table Creation — Quick Prompts

```plaintext
Create a table 'Book' (book) in app "Library Management" with columns: title string mandatory, author string, publication_date glide_date. Wait until done.
```

```plaintext
Create an extendable table 'Task Child' (task_child) extending task in app "Library Management".
```

```plaintext
Create table 'Issue' (issue) in app "Library Management" with auto-number prefix=ISS, start=1000, digits=3.
```

### Add Columns — Quick Prompts

```plaintext
Add columns priority choice[High,Medium,Low] and due_date glide_date to table book in app "Library Management". Wait until done.
```

```plaintext
Add reference fields requester->sys_user (display) and related_incident->incident to table book in app "Library Management".
```

### ACLs — Quick Prompts

```plaintext
Give role user read-only access to table book in app "Library Management".
```

```plaintext
Grant admin full access and user read-only on table book in app "Library Management".
```

### End-to-End — Quick Sequence

```plaintext
1) Create application "Library Management" (scoped) with default admin/user roles.
2) Create table 'Book' (book) in app "Library Management" with columns: title (string, mandatory), author (string), publication_date (glide_date). Wait until done.
3) Add columns priority (choice: High/Medium/Low) and due_date (glide_date) to table book in app "Library Management". Wait until done.
4) Add ACLs on table book: admin full, user read-only.
```

## Chat-style prompts

```plaintext
Make me a new 'Book' table in my Library app (by name) with fields: title (required), author, publication_date (date). Please wait for completion.
```

```plaintext
Add 'priority' (choice: High/Medium/Low) and 'due_date' (date) to table book in the "Library Management" app. Wait until it's done.
```

```plaintext
Set ACLs so that editors (editor role) can create and update but cannot delete on table book in the "Library Management" app.
```

```plaintext
Create a scoped application called "Library Management" with default admin and user roles. Short description: "Custom app for managing books".
```

## Fill-in-the-blank templates

```plaintext
Create a table '<Readable Label>' (<tablename>) in app named <App Name> (or scope <x_scope> / sys_id <sys_id>) with columns: <name type [props]>, <name type [props]>. [Wait until done]
```

```plaintext
Add columns <name type [props]>, <name type [props]> to table <tablename> in app named <App Name> (or scope <x_scope> / sys_id <sys_id>). [Wait until done]
```

```plaintext
Add ACLs to table <tablename> in app named <App Name> (or scope <x_scope> / sys_id <sys_id>): <role_name> -> { read: <bool>, write: <bool>, delete: <bool>, create: <bool> }
```

```plaintext
Create application
Action: create_application
Application name: <App Name>
Scope: <scoped|global>
Roles: <role1, role2, ...>
Short description: <optional>
```

---

## Create Table — Minimal

```plaintext
Create a new table in ServiceNow using the App Creator API.
Action: create_table
App name: <App Name>  
Table name: <tablename>
Label: <Readable Label>
```

## Create Table — With Columns

```plaintext
Create a new table.
Action: create_table
App name: <App Name>
Name: <tablename>
Label: <Readable Label>
Columns:
- name: description, label: Description, type: string, length: 1000
- name: status, label: Status, type: choice, choices: [ {label: New, value: new}, {label: In Progress, value: in_progress}, {label: Complete, value: complete} ]
- name: assigned_to, label: Assigned To, type: reference, reference: sys_user
```

## Create Table — With Auto Numbering

```plaintext
Create a new table with auto numbering.
Action: create_table
App name: <App Name>
Name: <tablename>
Label: <Readable Label>
Auto number: { prefix: <PREFIX>, number: 1000, digits: 3 }
Columns:
- name: title, label: Title, type: string, mandatory: true
- name: my_date, label: My Date, type: glide_date
```

## Create Table — Extend Base Table + Domain Separation

```plaintext
Create a new extendable table that extends task and is domain-separated.
Action: create_table
App name: <App Name>
Name: <tablename>
Label: <Readable Label>
Is extendable: true
Domain separate: true
Extends: task
```

## Create Table — Wait For Completion (polling)

```plaintext
Create a new table and wait for it to complete.
Action: create_table
App name: <App Name>
Name: <tablename>
Label: <Readable Label>
Wait for completion: true
Poll every (ms): 2000
Timeout (ms): 120000
```

## Create Table — Example: Library Management

```plaintext
Create a Book table in my Library application and wait for completion.
Action: create_table
App name: Library Management
Name: book
Label: Book
Columns:
- name: title, label: Title, type: string, mandatory: true
- name: author, label: Author, type: string
- name: publication_date, label: Publication Date, type: glide_date
Wait for completion: true
```

---

## Add Columns — Minimal

```plaintext
Add columns to an existing table.
Action: add_columns
App name: <App Name>
Table: <tablename>
Columns:
- name: priority, label: Priority, type: choice, choices: [ {label: High, value: high}, {label: Medium, value: medium}, {label: Low, value: low} ]
- name: due_date, label: Due Date, type: glide_date
```

## Add Columns — Reference + Display Field

```plaintext
Add new reference fields and set display.
Action: add_columns
App name: <App Name>  
Table: <tablename>
Columns:
- name: requester, label: Requester, type: reference, reference: sys_user, display: true
- name: related_incident, label: Related Incident, type: reference, reference: incident
```

## Add Columns — Wait For Completion (polling)

```plaintext
Add columns and wait for completion.
Action: add_columns
App name: <App Name>
Table: <tablename>
Columns:
- name: cost, label: Cost, type: currency
- name: success_rate, label: Success Rate, type: percent_complete
Wait for completion: true
Poll every (ms): 1500
Timeout (ms): 90000
```

---

## Add ACLs — Single Role (Read-only)

```plaintext
Add ACLs to make the table read-only for a specific role.
Action: add_acls
App name: <App Name>
Table: <tablename>
Access controls:
- roleName: user
  permissions: { read: true, write: false, delete: false, create: false }
```

## Add ACLs — Multiple Roles (Admin full, User read-only)

```plaintext
Add ACLs for admin and user roles.
Action: add_acls
App name: Library Management
Table: book
Access controls:
- roleName: admin
  permissions: { read: true, write: true, delete: true, create: true }
- roleName: user
  permissions: { read: true, write: false, delete: false, create: false }
```

## Add ACLs — Deny Deletes For Editors

```plaintext
Add ACLs such that editors can create and update but cannot delete.
Action: add_acls
App name: Library Management
Table: book
Access controls:
- roleName: editor
  permissions: { read: true, write: true, delete: false, create: true }
```

---

## Advanced Variations

### Create Table — Choice Field With Duplicated Values (Allowed)

```plaintext
Create a table with a choice field that has duplicate values.
Action: create_table
App name: <App Name>
Name: <tablename>
Label: <Readable Label>
Columns:
- name: a_choice, label: A Choice, type: choice,
  choices: [ {label: First, value: first}, {label: Second, value: second}, {label: Another Second, value: second} ]
```

### Add Columns — Mandatory String With Length

```plaintext
Add a mandatory string column with length.
Action: add_columns
App name: <App Name>
Table: <tablename>
Columns:
- name: summary, label: Summary, type: string, length: 200, mandatory: true
```

### Add ACLs — Mixed Permissions Set

```plaintext
Configure mixed ACLs for multiple roles.
Action: add_acls
App name: Library Management
Table: book
Access controls:
- roleName: auditor
  permissions: { read: true, write: false, delete: false, create: false }
- roleName: contributor
  permissions: { read: true, write: true, delete: false, create: true }
```

---

## Tips

- Polling only applies to create_table and add_columns.
- For `add_acls`, the tool returns created ACL metadata immediately.
- You can specify the application by name, scope string, or sys_id. Name/scope are recommended; sys_id is still supported.
- You may provide unscoped table and role names; the tool will auto-prefix them with the app scope internally.
- For reference fields, provide a valid target table (e.g., `sys_user`, `incident`).
- For ACLs, prefer `roleName` (the tool resolves to sys_id automatically). `roleSysId` is also supported.
