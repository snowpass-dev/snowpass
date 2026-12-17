# Application Creation Tool

This tool allows you to create scaffolded applications in ServiceNow using the Template API.

## Usage

The `create_application` tool creates a new application using the ServiceNow Template API. It provides a simple way to scaffold applications with predefined roles and configurations.

### Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `applicationName` | string | Yes | Name of the application to create |
| `templateSysId` | string | No | Template system ID (defaults to standard application template) |
| `roles` | array | No | Application roles (defaults to admin and user roles) |
| `scope` | string | No | Application scope: 'scoped' or 'global' (defaults to 'scoped') |
| `shortDescription` | string | No | Short description of the application |

### Default Values

- **Template System ID**: `5b4039a277a3311000381995ba5a99c4` (Standard Application Template)
- **Roles**: 
  - Admin role: `{ name: 'admin', description: 'Admin role for the application' }`
  - User role: `{ name: 'user', description: 'User role for the application' }`
- **Scope**: `scoped`
- **Short Description**: If not provided, it will be generated as `Custom Application for [applicationName] [made using Snowpass]`

### Example

```javascript
// Basic usage with minimal parameters
{
  "applicationName": "MyApp"
}

// Advanced usage with custom parameters
{
  "applicationName": "HR Portal",
  "templateSysId": "5b4039a277a3311000381995ba5a99c4",
  "roles": [
    {
      "name": "admin",
      "description": "Admin role for HR Portal"
    },
    {
      "name": "user",
      "description": "User role for HR Portal"
    },
    {
      "name": "hr_manager",
      "description": "HR Manager role with additional permissions"
    }
  ],
  "scope": "scoped",
  "shortDescription": "Human Resources Portal Application [made using Snowpass]"
}
```

## API Details

This tool uses the ServiceNow Template API endpoint:

```
POST /api/now/templates
```

The API request body includes:
- `template_sys_id`: The template to use for creating the application
- `variables`: Configuration variables for the application including name, roles, scope, and description

---

## App Creator Table Operations Tool

The `app_creator_table_operations` tool provides a unified interface for table creation, column addition, and ACL management using the ServiceNow App Creator API.

### Features

- Create new tables with columns and auto-numbering
- Add columns to existing tables
- Add role-based access controls (ACLs) to tables
- Optionally wait for asynchronous operations to complete

### Usage Examples

You can now identify the target application by:

- appName: the human-readable application name (recommended)
- appScope: the application scope string (e.g., x_snc_library_ma_0)
- appScopeSysId: the application scope sys_id (still supported)

#### Create a New Table

```javascript
const result = await app_creator_table_operations({
  action: "create_table",
  // Option A: by name
  appName: "Library Management",
  // Option B: by scope
  // appScope: "x_snc_library_ma_0",
  // Option C: legacy by sys_id
  // appScopeSysId: "your_app_sys_id",
  create: {
    name: "x_your_scope_tablename",
    label: "Example Table",
    is_extendable: true,
    domain_separate: false,
    extends: "task",
    auto_number: {
      prefix: "EXAMPLE",
      number: 1000,
      digits: 3
    },
    columns: [
      { name: "description", label: "Description", type: "string", length: 1000 },
      { 
        name: "status", label: "Status", type: "choice",
        choices: [
          { label: "New", value: "new" },
          { label: "In Progress", value: "in_progress" },
          { label: "Complete", value: "complete" }
        ]
      }
    ]
  },
  waitForCompletion: true
});
```

#### Add Columns to an Existing Table

```javascript
const result = await app_creator_table_operations({
  action: "add_columns",
  appName: "Library Management",
  table: "x_your_scope_tablename",
  addColumns: {
    columns: [
      {
        name: "priority",
        label: "Priority",
        type: "choice",
        choices: [
          { label: "High", value: "high" },
          { label: "Medium", value: "medium" },
          { label: "Low", value: "low" }
        ]
      },
      { name: "due_date", label: "Due Date", type: "glide_date" }
    ]
  },
  waitForCompletion: true
});
```

#### Add ACLs to a Table

```javascript
const result = await app_creator_table_operations({
  action: "add_acls",
  appScope: "x_snc_library_ma_0",
  table: "x_your_scope_tablename",
  addAcls: {
    accessControls: [
      {
        // Prefer roleName, the tool will resolve to sys_id automatically
        roleName: "x_snc_library_ma_0.admin",
        permissions: { read: true, write: true, delete: false, create: true }
      }
    ]
  }
});
```

### Parameters

- `action`: `create_table` | `add_columns` | `add_acls`
- `appName`: application display name (tool resolves the scope sys_id automatically)
- `appScope`: application scope string (tool resolves the scope sys_id automatically)
- `appScopeSysId`: application scope sys_id (optional, still supported)
- `table`: required for `add_columns` and `add_acls`
- `create`: payload for table creation
- `addColumns`: payload for adding columns
- `addAcls`: payload for ACLs
  - `accessControls[]`: list of ACL entries, each with either:
    - `roleName`: role name (preferred) — will be resolved to sys_id automatically
    - `roleSysId`: role sys_id (also supported)
    - `permissions`: `{ read, write, delete, create }`
- `waitForCompletion`: only for `create_table` and `add_columns`
- `pollEveryMs`, `timeoutMs`: polling configuration

### Notes

- For `create_table` and `add_columns`, the tool can poll and return the final progress worker when `waitForCompletion` is true.
- For `add_acls`, the tool returns created ACL metadata immediately.
- When using `addAcls`, prefer `roleName` over `roleSysId` for better readability and maintainability.

### Related Docs

- Prompt cheatsheet: `src/tools/application/docs/app_creator_table_operations_prompts.md`

---

## Browser Authentication

Instance tools are not part of this toolset — see [`src/tools/instance/README.md`](../instance/README.md) for `list_instances`, `authenticate_user_servicenow_internal`, and `refresh_connection`. Tools in this toolset accept the optional `instanceUrl` parameter and resolve credentials through the unified instance-credentials service ([`src/auth/README.md`](../../auth/README.md)).

