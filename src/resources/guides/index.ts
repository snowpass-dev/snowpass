/**
 * Guides: short operating notes for agents, served as MCP resources.
 *
 * MCP has no "skill" primitive, so judgement-heavy advice lives here and
 * mechanical checks live in the tools themselves. Server instructions and
 * tool errors point agents at these URIs.
 */
export interface GuideResource {
	uri: string;
	name: string;
	description: string;
	mimeType: string;
	getContent: () => Promise<string>;
}

const permissionErrorsGuideText = `# Diagnosing ServiceNow permission errors

A 403, "Insufficient rights", or "ACL Exception ... due to security constraints" has several possible causes, and they are independent. Fixing one does not fix the others. Work through these in order and stop when you find the cause.

## 1. Look for a role that blocks writes

Some roles take access away instead of granting it. \`snc_read_only\` blocks every insert, update and delete for the user who holds it, whatever other roles they have. Read-only or audit roles are often given on purpose to integration accounts.

- Query \`sys_user_has_role\` for the user (\`user=<sys_id>\`) and read the **whole** list. Don't just check that the role you expect is there.
- If a write is refused even though the expected role is present, look for a read-only or lockdown role. Granting more roles cannot outrank it. The fix is removing it, and that is the instance owner's call, not yours.

## 2. Check ACLs for the operation

ACLs (\`sys_security_acl\`) decide what the calling user may read, write, create or delete. They apply to REST calls, the UI, and anything the user's session does.

- Record ACLs and field ACLs are separate. A user can pass the record ACL (\`incident\`) and still be denied a field (\`incident.short_description\`, or the wildcard \`incident.*\`).
- A table that extends another (a custom table extending \`task\`) falls back to the parent's field ACLs when it has none of its own. Those can require roles the user doesn't have, so every field reads as read-only even though the record ACL passes. Fix: add \`<child_table>.*\` field ACLs on the child for the operation.
- \`field\` on an ACL names one field. Granting several fields means several ACL records.

## 3. Check cross-scope access (only for scoped server code)

When server code in a scoped app (a script include, business rule or scripted REST API) reaches a table or script in another scope, the platform also checks \`sys_scope_privilege\` for the calling **app**, separately from the user's ACLs.

- This does not apply to direct REST calls from a client. Those are judged only on the user.
- A script that works as a background script in global scope proves nothing about the same code running inside a scoped app, and the reverse is also true.
- Don't guess the target scope. Read the \`sys_scope_privilege\` records the platform generated, or ask the owning app's team.

## When rows go missing without an error

Row-level ACLs don't raise an error on reads. They remove rows after the page limit is applied, so a page comes back short. Snowpass's \`get_table_data\` warns when the instance counts more matches (\`meta.total\`) than it returned. To find which rows are hidden, compare a count or group-by on the same filter with the rows you can actually read.

## What not to do

- Don't capture or replay another user's session to get around a refusal. A refusal usually means a person has to decide something.
- Don't grant \`admin\` to make an error go away. Find the layer that refused and fix that.
`;

export const permissionErrorsGuide: GuideResource = {
	uri: "guide://snowpass/permission-errors",
	name: "Diagnosing permission errors",
	description:
		"How to find which layer refused a ServiceNow request (read-only roles, ACLs, cross-scope privileges) and what not to do about it.",
	mimeType: "text/markdown",
	getContent: async () => permissionErrorsGuideText
};

const serverScriptsGuideText = `# Server scripts (GlideRecord) that fail without saying so

For agents writing background scripts, script includes, business rules or fix scripts. Every item below was checked against a live instance.

## Writes: check the return value, then read back

\`insert()\`, \`update()\` and \`deleteRecord()\` don't throw when an ACL, business rule or data policy refuses the write. They return null/false. And the GlideRecord you wrote through still returns the values you set, so reading from it proves nothing.

\`\`\`javascript
var id = gr.insert();
if (!id) { gs.print('INSERT REFUSED'); }
var check = new GlideRecord('incident');
if (check.get(id)) { gs.print('stored: ' + check.getValue('short_description')); }
\`\`\`

Always print or return the result of the write call, then confirm through a **fresh** GlideRecord.

## Queries: a misspelled field returns every row

\`addQuery('zz_typo', 'x')\` and \`addEncodedQuery('zz_typo=1')\` don't fail. The condition is dropped and the query returns the whole table. That's dangerous before an \`update()\` or \`deleteRecord()\` loop.

- Check names first: \`gr.isValidField('field_name')\` returns false for a field that doesn't exist.
- Compare counts: run the query with and without the condition. If the filtered count equals the unfiltered count, the condition probably did nothing.

## LIKE means different things in scripts and in encoded queries

- In **GlideRecord** \`addQuery(field, 'LIKE', value)\`, the value needs SQL wildcards. \`'LIKE', 'email'\` matches almost nothing; \`'LIKE', '%email%'\` is "contains". A bare \`'NOT LIKE', 'x'\` excludes almost nothing.
- In **encoded queries** (\`addEncodedQuery\`, REST \`sysparm_query\`), \`LIKE\` already means "contains", and a \`%\` is matched literally. \`short_descriptionLIKE%email%\` finds nothing.
- \`CONTAINS\` / \`DOES NOT CONTAIN\` behave the same in both. Prefer them.

## Encoded-query traps

- \`ORDERBYDESC\` goes **before** the field: \`ORDERBYDESCsys_created_on\`. Written after the field, it's ignored and nothing sorts.
- \`^NQ\` starts a new OR group. A condition added after it filters only that group. Repeat shared conditions in every group.
- An operator GlideRecord doesn't recognise makes the condition match nothing, while over REST the same mistake returns every row. Either way the result is wrong without an error.

## Counting under ACLs

\`GlideRecordSecure.getRowCount()\` can report rows that a scripted read ACL will hide during \`next()\`. To count what a user can actually see, loop with \`while (gr.next()) count++\`.

## Report results so the caller can check them

End background scripts by printing a clear summary (\`gs.print('updated=' + n + ' refused=' + m)\`) instead of relying on silence. \`execute_background_script\` returns printed output, and silence can't tell success from a no-op.
`;

export const serverScriptsGuide: GuideResource = {
	uri: "guide://snowpass/server-scripts",
	name: "Server scripts that fail silently",
	description:
		"GlideRecord writes and queries that report success while doing nothing, and how to check them. Read before writing a background script or script include.",
	mimeType: "text/markdown",
	getContent: async () => serverScriptsGuideText
};

const servicePortalGuideText = `# Service Portal: build the UI in code

## The default: write the UI as code

When asked to build a portal page or UI, write it as complete custom widgets: HTML template, client controller, server script and CSS, all in code you control. Use \`create_sp_widget\` / \`update_sp_widget\`, then place the widget on a page with \`add_widget_to_page\`.

Don't assemble a UI out of existing out-of-the-box widgets and option tweaks unless the user asks for that. Code is reviewable, diffable and repeatable. A pile of configured instances isn't.

## But read what's there first

Before changing an existing portal, read it: \`get_sp_pages\`, \`get_page_layout\`, \`get_sp_widget\`. Match its conventions (theme, CSS variables, the services and widgets it already uses). Reuse an existing widget when it does exactly what's needed, and don't fork it just to restyle it.

## Widget code notes

- Service Portal widgets run AngularJS 1.x. In the client controller, use \`c.data\` / \`c.server.update()\` (or \`c.server.get()\`) for round trips. Don't call \`$http\` against the Table API from the client when the server script can do it.
- Widget server scripts run as the logged-in user, but plain \`GlideRecord\` ignores ACLs, so a widget can show data that user isn't allowed to see. Use \`GlideRecordSecure\` for anything user-facing.
- **Blank dropdown bug:** in \`ng-options\`, don't combine the \`as\` form with \`track by\`. \`ng-options="x.id as x.name for x in c.items track by x.id"\` renders an empty select even when the model holds a valid id. Drop \`track by\` when you use \`as\`. (\`track by\` alone, or in \`ng-repeat\`, is fine.)
- Keep widget CSS scoped to the widget's own classes. Portal pages load many widgets together.
`;

export const servicePortalGuide: GuideResource = {
	uri: "guide://snowpass/service-portal",
	name: "Service Portal: build the UI in code",
	description:
		"Default to complete custom widgets written in code; read the existing portal first; AngularJS pitfalls.",
	mimeType: "text/markdown",
	getContent: async () => servicePortalGuideText
};

const buildingOnServicenowGuideText = `# Building on ServiceNow: design choices that come back to hurt

Advice for agents designing apps, jobs and integrations. Each item is a choice that looks fine on day one and costs you later.

## Don't keep frequently changing state in sys_properties

\`gs.setProperty()\` flushes cached data on every node of the instance each time it writes. That's fine for a flag a person flips a few times a day. It becomes a problem when a scheduled job writes a lock, heartbeat or cursor every minute, and the whole instance slows down.

- For state written on every run, use a small table of your own that extends nothing and has auditing off.
- Avoid tables that extend \`sys_metadata\` (application files) for this. Every write there creates update-set and audit churn.
- The line between the two is how often it's written, not what the data means.

## Don't log your app's own failures as incidents

Every incident insert runs every business rule, SLA, notification and metric on the incident table. On a typical instance that is over a hundred rules per record. An internal job failing isn't a service outage either.

- Record internal failures in your app's own table, linked to the work they block.
- Create incidents only when a person outside your app has to act, and let the instance owner turn that off.
- Before choosing, count what an insert would trigger: active business rules on \`incident\` **and** on \`task\`, which incident inherits (\`sys_script\`, \`collection=incident^active=true\`, then \`collection=task^active=true\`), plus notifications (\`sysevent_email_action\`) and SLA definitions (\`contract_sla\`). On one demo instance that came to 114 business rules, 34 notifications and 16 SLAs.

## Don't name columns after GlideRecord methods

A column named \`operation\`, \`update\`, \`insert\`, \`getValue\` and so on hides the GlideRecord method with the same name. \`current.operation()\` in a business rule then breaks, and nothing in the error points at the column.

## Shared properties in parallel tests

If tests flip an instance-wide property (a kill switch or feature flag), set it back to its known safe value when they finish. Don't restore a value captured at the start: when tests run in parallel, that captured value may be another test's temporary setting.

## Check before you trust a write

ServiceNow often reports success for writes it ignored. See the \`guide://snowpass/server-scripts\` resource for server code. Snowpass's own write tools already compare what was stored with what was sent.
`;

export const buildingOnServicenowGuide: GuideResource = {
	uri: "guide://snowpass/building-on-servicenow",
	name: "Building on ServiceNow",
	description:
		"Design choices for apps, jobs and integrations that cause trouble later: per-run state in sys_properties, incidents for internal failures, column names that shadow GlideRecord methods.",
	mimeType: "text/markdown",
	getContent: async () => buildingOnServicenowGuideText
};

export const guideResources: GuideResource[] = [
	permissionErrorsGuide,
	serverScriptsGuide,
	servicePortalGuide,
	buildingOnServicenowGuide
];
