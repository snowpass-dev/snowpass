# Resources

> Expose data and content from your servers to LLMs

Resources are a core primitive in the Model Context Protocol (MCP) that allow servers to expose data and content that can be read by clients and used as context for LLM interactions.

<Note>
  Resources are designed to be **application-controlled**, meaning that the client application can decide how and when they should be used.
  Different MCP clients may handle resources differently. For example:

  * Some clients (for example, Claude Desktop) require users to explicitly select resources before they can be used
  * Other clients might automatically select resources based on heuristics
  * Some implementations may even allow the AI model itself to determine which resources to use

</Note>

## ServiceNow MCP Resources

The ServiceNow MCP server currently provides the following resources:

### Table Relationship Diagram Generator Prompt

URI: `prompt://servicenow-mcp/arb/doc_generator`

This resource provides access to the Table Relationship Diagram Generator prompt content. It's designed for clients that don't directly support MCP prompts but can use resources. The prompt helps generate comprehensive documentation that visualizes and describes relationships between ServiceNow tables.
