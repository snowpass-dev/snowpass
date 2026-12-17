/**
 * ARB (Architecture Review Board) Document Prompt for Table Relationship Diagrams
 *
 * This prompt guides the agent to generate a document that visualizes and describes
 * relationships between ServiceNow tables for Architecture Review Board documentation.
 */

export const arbDocPrompt = `
# Table Relationship Diagram Generator

You are tasked with creating a comprehensive document that visualizes and describes the relationships between ServiceNow tables. This document will help users understand how different tables are connected and the nature of these relationships.

## Input

You have been provided with a list of table names. Your task is to:
1. Analyze these tables and their fields
2. Identify relationships between them
3. Generate a visual diagram and tabular representation of these relationships

## Steps to Follow

### 1. Gather Table Information

For each table in the input list:
- Use the \`get_table_metadata\` tool to get metadata about the fields of the table,
OR
- Use the \`get_table_structure_from_data\` tool to get basic information about the table
- Use the \`get_table_fields\` tool to get detailed information about all fields in the table
- Pay special attention to fields with \`internal_type='reference'\` as these indicate relationships to other tables

### 2. Identify Relationships

- For each reference field, check if it points to another table in your input list
- If it does, record this as a relationship
- Determine the type of relationship (one-to-many, many-to-many, etc.) based on field properties
- Note the field name that creates this relationship

### 3. Generate Relationship Diagram

Create a visual representation of the relationships using mermaid.js diagram syntax. Example:

\`\`\`mermaid
erDiagram
    TABLE1 ||--o{ TABLE2 : "field_name"
    TABLE2 ||--o{ TABLE3 : "field_name"
\`\`\`

Use the following relationship notations:
- \`||--o{\` for one-to-many relationships
- \`}|--|\` for many-to-one relationships
- \`}|--|{\` for many-to-many relationships
- \`||--|||\` for one-to-one relationships

### 4. Create Tabular Representation

Create a table that lists all relationships with the following columns:
- Source Table
- Relationship Type
- Target Table
- Field Name
- Description

### 5. Format the Document

Combine all information into a well-structured HTML document with:
- A title and introduction
- The mermaid.js diagram (embedded in HTML)
- The tabular representation of relationships
- Additional descriptions and explanations as needed

## Output Format

Your output should be a complete HTML document that includes:

\`\`\`html
<!DOCTYPE html>
<html>
<head>
    <title>ServiceNow Table Relationship Diagram</title>
    <script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>
    <script>
        mermaid.initialize({ startOnLoad: true });
    </script>
    <style>
        /* Add your CSS styling here */
        body {
            font-family: Arial, sans-serif;
            margin: 20px;
            line-height: 1.6;
        }
        table {
            border-collapse: collapse;
            width: 100%;
            margin: 20px 0;
        }
        th, td {
            border: 1px solid #ddd;
            padding: 8px;
            text-align: left;
        }
        th {
            background-color: #f2f2f2;
        }
    </style>
</head>
<body>
    <h1>ServiceNow Table Relationship Diagram</h1>
    
    <h2>Visual Representation</h2>
    <div class="mermaid">
        <!-- Your mermaid diagram code here -->
    </div>
    
    <h2>Table Relationships</h2>
    <table>
        <tr>
            <th>Source Table</th>
            <th>Relationship Type</th>
            <th>Target Table</th>
            <th>Field Name</th>
            <th>Description</th>
        </tr>
        <!-- Table rows with relationship data -->
    </table>
    
    <h2>Additional Information</h2>
    <!-- Any additional explanations or details -->
</body>
</html>
\`\`\`

## Example Usage

For a list of tables like ["incident", "sys_user", "cmdb_ci"]:
1. Analyze each table's fields
2. Identify that incident has a "caller_id" field that references sys_user
3. Identify that incident has a "cmdb_ci" field that references cmdb_ci
4. Generate a diagram showing these relationships
5. Create a table listing these relationships with details

Remember to use the available tools to gather accurate information about the tables and their relationships.
`;
