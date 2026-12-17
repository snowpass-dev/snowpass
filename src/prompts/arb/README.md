# Table Relationship Diagram Generator

## Overview

The Table Relationship Diagram Generator is a powerful prompt designed to help visualize and document relationships between ServiceNow tables. It's particularly useful for architecture reviews, system documentation, and understanding complex data models within ServiceNow instances.

## Key Features

- **Table Analysis**: Examines table structures and field definitions
- **Relationship Mapping**: Identifies and visualizes relationships between tables
- **Interactive Diagrams**: Generates mermaid.js diagrams for visual representation
- **Comprehensive Documentation**: Creates detailed relationship documentation
- **Flexible Input**: Works with any set of ServiceNow tables

## Implementation Details

### Files

- `arbDocPrompt.ts`: Contains the main prompt template and instructions
- `index.ts`: Exports the prompt in MCP-compatible format

### How It Works

1. **Input Processing**:
   - Accepts a list of table names to analyze
   - Validates table existence and accessibility

2. **Analysis Phase**:
   - Retrieves table structures using `get_table_structure_from_data`
   - Examines fields to identify reference fields
   - Maps relationships between the specified tables

3. **Document Generation**:
   - Creates visual diagrams using mermaid.js syntax
   - Builds tabular relationship documentation
   - Formats output in a clean, readable HTML document

## Usage

### As an MCP Prompt

```typescript
const response = await client.prompts.get({
  name: 'arb_doc_generator',
  arguments: {
    table_names: ['incident', 'sys_user', 'cmdb_ci']
  }
});
```

### As a Resource

For clients that don't support MCP prompts directly, access the prompt content via the resource:

```
prompt://servicenow-mcp/arb/doc_generator
```

## Output Format

The prompt generates an HTML document containing:

1. **Visual Diagram**: Interactive mermaid.js diagram showing table relationships
2. **Relationship Table**: Detailed tabular view of all identified relationships
3. **Table Metadata**: Summary information about each analyzed table

## Best Practices

1. **Start Small**: Begin with 2-3 related tables to understand the output format
2. **Group Related Tables**: Analyze tables that are logically related to each other
3. **Review Output**: The generated documentation should be reviewed for accuracy
4. **Use in Claude Desktop**: For best results, use this prompt in Claude Desktop

## Example Output

```mermaid
erDiagram
    INCIDENT ||--o{ SYS_USER : "caller_id"
    INCIDENT ||--o{ CMDB_CI : "cmdb_ci"
    CMDB_CI ||--o{ SYS_USER : "owned_by"
```

## Dependencies

- ServiceNow MCP Server with table access permissions
- MCP client that supports prompts or resources
- Modern web browser for viewing generated diagrams

## Troubleshooting

- **Missing Relationships**: Ensure reference fields are properly defined in ServiceNow
- **Permission Issues**: Verify the MCP server has necessary table read permissions
- **Rendering Problems**: Use a modern browser that supports mermaid.js for diagrams

## Related Resources

- [ServiceNow Table API Documentation](https://developer.servicenow.com/dev.do#!/reference/api/sandiego/rest/c_TableAPI)
- [Mermaid.js Documentation](https://mermaid-js.github.io/mermaid/)
- [MCP Protocol Documentation](https://modelcontextprotocol.io/)
