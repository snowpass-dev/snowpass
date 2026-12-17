# Prompts

> Create reusable prompt templates and workflows

Prompts enable servers to define reusable prompt templates and workflows that clients can easily surface to users and LLMs. They provide a powerful way to standardize and share common LLM interactions.

<Note>
  Prompts are designed to be **user-controlled**, meaning they are exposed from servers to clients with the intention of the user being able to explicitly select them for use.
</Note>

## Snowpass Prompts

Snowpass currently provides the following prompts:

Each prompt object declares its inputs as the spec `arguments` array (`{ name, description, required }`, the only fields `PromptArgumentSchema` allows), so `prompts/list` advertises them to clients; an argument's type and default are stated in its description. Non-spec metadata (`model`, `examples`) lives under `_meta`. Per-prompt argument validators (`argumentValidators.ts`) and text renderers (`promptRenderers.ts`) are kept outside the prompt objects; a prompt without a renderer is returned by `prompts/get` unchanged.

### ARB Document Generator

The Architecture Review Board (ARB) Document Generator prompt helps create comprehensive documentation that visualizes and describes relationships between ServiceNow tables. This is particularly useful for understanding complex table relationships in ServiceNow instances.

This prompt:
- Analyzes tables and their fields
- Identifies relationships between tables
- Generates visual diagrams using mermaid.js
- Creates tabular representations of relationships

The prompt is available both as an MCP prompt (`arb_doc_generator`) and as an MCP resource (`prompt://snowpass/arb/doc_generator`) for clients that don't support prompts directly.

> [!NOTE]  
> For best result, use the ARB Doc Generator in Claude Desktop app.

### Session Timeout One Day

The Session Timeout One Day prompt (`session_timeout_one_day`) guides an agent through finding every session-lifetime timeout system property (`sys_properties`) on a ServiceNow instance and setting it to a target, one day (1440 minutes) by default. It re-discovers the records on each instance and does not hard-code sys_ids.

Arguments:
- `instance_url` (optional): the ServiceNow origin, passed as `instanceUrl` on every generic tool call. When omitted, the instance configured through `SNOWPASS_BASE_URL` is used.
- `target_minutes` (optional, default `1440`): the target value in minutes. 1440 is the documented cap for `glide.ui.session_timeout`.
- `apply` (optional, default `false`): when `false`, the agent only reports the planned changes. When `true`, it writes them one record at a time and reads each one back.

This prompt:
- Changes only the six in-scope session-lifetime properties (`glide.ui.session_timeout`, `glide.guest.session_timeout`, `glide.unauthorized.session_timeout`, and the `active.session.life_span` properties for the UI, guest and integrations sessions)
- Excludes warning windows, cookie lifetimes, Virtual Agent idle timeouts, operation timeouts and credential expiries, and never creates `glide.integration.session_timeout` when it has no record
- Converts minutes to seconds or milliseconds when a property uses those units, and writes every value as a string
- Warns before a write that the `life_span` properties end active sessions one day after login, and that lowering the guest timeout limits guest session memory use

After the checks below pass, `prompts/get` renders the arguments into the returned text: a "Resolved arguments (from prompts/get)" block right after the heading lists `instance_url` (or that it was omitted and `SNOWPASS_BASE_URL` is used), `target_minutes` (default `1440`) and `apply` (default `false`), with the defaults resolved by the server. Values are sanitised (backticks, line breaks and control characters replaced) so they cannot break out of their code span. A refused request never renders any text.

In the report table, a property whose current value already equals the converted target is reported as `unchanged` and is not written, even when `apply` is `true`; only properties whose value differs are written.

The server checks the arguments in `prompts/get` before it returns the prompt text. An `instance_url` that is not a usable http(s) URL — or an omitted `instance_url` with no `SNOWPASS_BASE_URL` configured — is refused with an error, and the prompt text is never sent. Non-positive or non-integer `target_minutes` and `apply` values other than `true` or `false` are refused the same way. The check only runs when the client sends the arguments, so the prompt text still tells the agent to refuse unsafe targets as a backstop.

> [!WARNING]
> Never run this prompt on a shared or production instance. The prompt tells the agent to refuse those targets; use it only on dev or test instances.

## UI integration

Prompts can be surfaced in client UIs as:

* Slash commands
* `@` commands
* Connectors, etc.
