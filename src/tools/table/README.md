# ServiceNow MCP Table Tools

This directory contains tools for interacting with ServiceNow tables.

## Standard Table Tools

- `get_table_metadata`: Retrieve metadata for all columns of a table
- `get_table_structure_from_data`: Get the structure/schema of a ServiceNow table
- `get_table_fields`: Get detailed field information for a ServiceNow table
- `get_table_data`: Get records from a ServiceNow table with pagination and ordering
- `get_table_record`: Fetch a single record from a ServiceNow table by sys_id or by name field. Optional `fields` (comma-separated, e.g. `number,short_description,state`) returns only those columns; omit it for the full record
- `get_table_record_count`: Get the total number of records in a ServiceNow table
- `create_table_record`: Create a new record in a ServiceNow table with validation for mandatory fields
- `update_table_record`: Update an existing record in a ServiceNow table

## App Creator Table Operations Tool (moved)

The `app_creator_table_operations` tool has moved to the Application Tools category.

See the following for up-to-date docs and examples:

- Application Tools README: `src/tools/application/README.md`
- Prompt cheatsheet: `src/tools/application/docs/app_creator_table_operations_prompts.md`
- Implementation: `src/tools/application/appCreatorTableOperations.ts`
