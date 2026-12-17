# Snowpass Tools

This directory contains the tools provided by Snowpass. These tools enable AI models to interact with ServiceNow instances through the Model Context Protocol (MCP).

## Table of Contents
- [Available Tools](#available-tools)
  - [Table Tools](#table-tools)
  - [Security Tools](#security-tools)
- [Directory Structure](#directory-structure)
- [Creating and Implementing Tools](#creating-and-implementing-tools)
- [Testing Your Tools](#testing-your-tools)
  - [Testing Strategy](#testing-strategy)
- [Additional Resources](#additional-resources)
- [Conclusion](#conclusion)



## Available Tools

### Table Tools
Tools for interacting with ServiceNow tables, including retrieving table structure, fields, data, and records.

| Tool | Description | Parameters |
|------|-------------|------------|
| `get_table_structure_from_data` | Get the structure/schema of a ServiceNow table | `table`: The name of the ServiceNow table |
| `get_table_fields` | Get detailed field information for a ServiceNow table | `table`: The name of the ServiceNow table |
| `get_table_data` | Get records from a ServiceNow table | `table`: The name of the ServiceNow table<br>`limit`: Maximum number of records (default: 10)<br>`query`: ServiceNow query string (optional) |
| `get_table_record` | Fetch a single record from a ServiceNow table | `table`: ServiceNow table name<br>`sys_id`: Record sys_id (optional)<br>`name`: Value in the record's name field (optional) |
| `get_table_record_count` | Get the total number of records in a ServiceNow table | `table`: The name of the ServiceNow table |
| `create_table_record` | Create a new record in a ServiceNow table | `table`: ServiceNow table name<br>`data`: Record data to create<br>`validateMandatoryFields`: Whether to validate mandatory fields (default: true) |

### Security Tools
Tools for retrieving security-related information, such as ACLs and comprehensive security details.

| Tool | Description | Parameters |
|------|-------------|------------|
| `get_table_acls` | Get Access Control List (ACL) information for a ServiceNow table | `table`: The name of the ServiceNow table |
| `get_security_info` | Get comprehensive security information for a ServiceNow table | `table`: The name of the ServiceNow table |

## Directory Structure

```
tools/
├── table/                  # Table-related tools
│   ├── getTableStructure.ts  # Tool for getting table structure
│   ├── getTableFields.ts     # Tool for getting table fields
│   ├── getTableData.ts       # Tool for getting table data
│   ├── getTableRecord.ts     # Tool for getting a single record
│   ├── getTableRecordCount.ts # Tool for getting record count
│   ├── createTableRecord.ts   # Tool for creating a record
│   └── index.ts              # The table toolset (lists its tool entries)
├── security/               # Security-related tools
│   ├── getTableAcls.ts       # Tool for getting table ACLs
│   ├── getSecurityInfo.ts    # Tool for getting security info
│   └── index.ts              # The security toolset (lists its tool entries)
└── utils.ts                # Tool utility functions
```

## Creating and Implementing Tools

This section provides a comprehensive guide to creating and implementing tools for Snowpass.

### Tool Implementation Pattern

When implementing tools, follow this standard pattern to ensure consistency and maintainability:

#### 1. Tool Definition

First, define the tool with its name, description, and input schema:

```typescript
/**
 * Tool definition for a ServiceNow operation
 */
import { Tool } from '@modelcontextprotocol/sdk/types.js';
import { makeSNGetRequest } from '../../services/servicenow.js';
import { logger } from '../../utils/index.js';

export const yourToolNameTool: Tool = {
  name: 'your_tool_name',
  description: 'Clear description of what your tool does',
  inputSchema: {
    type: 'object',
    properties: {
      // Define parameters with types and descriptions
      table: {
        type: 'string',
        description: 'The name of the ServiceNow table to interact with'
      },
      // Add more parameters as needed
      limit: {
        type: 'number',
        description: 'Maximum number of records to return'
      }
    },
    // Specify which parameters are required
    required: ['table']
  },
  // Optional annotations
  annotations: {
    title: "Human-Friendly Tool Name",
    readOnlyHint: true,  // Set to true if tool doesn't modify data
    openWorldHint: false  // Set to true if tool interacts with external systems
  }
};
```

#### 2. Handler Function

Implement the handler function that executes when the tool is invoked:

```typescript
/**
 * Handle the your_tool_name tool
 */
export async function handleYourToolName(args: { table: string; limit?: number }) {
  // Destructure and log the arguments
  const { table, limit = 10 } = args;
  logger.info('Your tool operation description', { table, limit });
  
  try {
    // Make ServiceNow API request
    const response = await makeSNGetRequest('your_endpoint', {
      sysparm_query: `your_query=${table}`,
      sysparm_limit: String(limit)
    });
    
    // Process the response
    const data = response.result;
    const formattedResponse = Array.isArray(data) ? data : [data];
    
    // Create a metadata wrapper for better context
    const metadata = {
      table,
      count: formattedResponse.length,
      timestamp: new Date().toISOString(),
      data: formattedResponse
    };
    
    // Return formatted response
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(metadata, null, 2)
        }
      ],
      // Optional structured content for programmatic use
      structuredContent: formattedResponse
    };
  } catch (error) {
    // Log the error
    logger.error('Tool execution failed', { tool: 'your_tool_name', error: getErrorMessage(error) });
    
    // Return error response using utility function
    return createToolResponse(null, getErrorMessage(error));
  }
}
```

#### 3. Export an Entry and Register It

In the tool file, tie the definition and handler together with a telemetry declaration:

```typescript
import { defineTool } from '../../toolsets/types.js';

export const yourToolNameEntry = defineTool({
  definition: yourToolNameTool,
  handle: handleYourToolName, // called as (args, ctx)
  telemetry: { kind: 'table', arg: 'table' } // or { kind: 'fixed', key } / { kind: 'none' }
});
```

Then add the entry to the `tools` array of the category's toolset in its index.ts. That is the only other edit: listing, dispatch and telemetry come from the entry.

```typescript
// In your category's index.ts file (e.g., table/index.ts)
import { yourToolNameEntry } from './yourToolName.js';

export const tableToolset: Toolset = {
  // id, description, defaultEnabled ...
  tools: [
    // ... existing entries
    yourToolNameEntry
  ]
};
```

### Creating a New Tool Category

If your tool doesn't fit into an existing category:

1. Create a new directory in the `tools/` directory (e.g., `tools/reporting/`)
2. Create your tool files in this directory
3. Create an `index.ts` file that exports the category's `Toolset` (id, description, defaultEnabled, `tools`)
4. Add the toolset to `TOOLSETS` in `src/toolsets/index.ts`

### Best Practices

1. **Single Responsibility**: Each tool file should handle one specific functionality
2. **Consistent Naming**: Follow the established naming conventions
   - Tool files: camelCase (e.g., `getTableData.ts`)
   - Tool names: snake_case (e.g., `get_table_data`)
   - Handler functions: camelCase with "handle" prefix (e.g., `handleGetTableData`)
3. **Documentation**: Include comprehensive documentation in your tool file
4. **Error Handling**: Implement proper error handling and logging
5. **Parameter Validation**: Validate all input parameters
6. **Testing**: Write tests for your tool

## Testing Your Tools

Before submitting a new tool, make sure to test it thoroughly:

1. Run the server in development mode:
   ```bash
   npm run dev
   ```

2. Use the MCP Inspector to test your tool:
   ```bash
   npx -y @modelcontextprotocol/inspector node dist/index.js
   ```

3. Test your tool with various inputs, including edge cases and verify error handling works correctly

### Testing Strategy

A comprehensive testing strategy should cover:

* **Functional testing**: Verify tools execute correctly with valid and invalid inputs
* **Integration testing**: Test interaction with external systems using real and mocked dependencies
* **Security testing**: Validate authentication, authorization, and input sanitization
* **Error handling**: Ensure tools properly report errors through the MCP protocol

## Additional Resources

For more information on the Model Context Protocol and tools, refer to the following resources:

- [MCP Documentation](https://modelcontextprotocol.io/introduction)
- [ServiceNow REST API Documentation](https://developer.servicenow.com/dev.do#!/reference/api/sandiego/rest/c_TableAPI)
- [JSON Schema](https://json-schema.org/understanding-json-schema/) for defining tool parameters

## Conclusion

By following this guide, you can create new tools that integrate with ServiceNow through the MCP server. The modular structure makes it easy to add, modify, and maintain tools while keeping the codebase organized and maintainable.
