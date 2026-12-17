---
name: create-feature
description: >-
  Use when the user asks to "create a feature", "add a new tool",
  "implement a new toolset", "add a new service", "build a feature",
  "add MCP tools", or describes a new capability for Snowpass.
  Also use when continuing partial feature work on a branch.
argument-hint: Feature description (e.g., "add CMDB tools for querying CI records")
---

# Feature Creator Skill (Agent-Orchestrated)

Thin orchestrator that understands user intent, designs architecture, spawns parallel implementation agents with comprehensive project rules injected, and validates everything wires up correctly. Each agent gets the full `references/project-rules.md` content so it can write correct code without exploring the codebase.

**Project rules location**: `.claude/skills/create-feature/references/project-rules.md`

---

## Phase 0: Branch Analysis & Feature Understanding

Lightweight phase — run in main context, no agents except optional branch-analyzer.

### Step 1: Branch Check

```bash
git rev-parse --abbrev-ref HEAD
```

- If on `dev/alpha`: ask user if they want a feature branch or want to work directly on `dev/alpha`.
- If on `feature/*`: proceed — this is the expected feature branch pattern.
- If on `dev/beta` or `master`: warn the user and suggest switching to `dev/alpha` or creating a feature branch.

### Step 2: Detect Partial Work

If on a `feature/*` branch, or on `dev/alpha` with uncommitted/committed changes:

Launch **branch-analyzer Agent** (general-purpose, description: `"analyze partial feature work"`):

```
You are a branch analyzer for Snowpass. Research only — do NOT edit files.

1. Check for uncommitted changes:
   git status --short

2. Get commits since dev/alpha divergence:
   git log dev/alpha..HEAD --oneline --no-decorate
   (If already on dev/alpha, skip — use git diff HEAD~5..HEAD --name-only instead)

3. List all changed/new files:
   git diff dev/alpha..HEAD --name-only
   (Or git diff HEAD~5..HEAD --name-only if on dev/alpha)

4. For each changed file, categorize it against this wiring checklist:
   - [ ] Service function(s) in src/services/{category}/
   - [ ] Service index: src/services/{category}/index.ts
   - [ ] Re-export in src/services/index.ts
   - [ ] Tool file(s) in src/tools/{category}/
   - [ ] defineTool entries in the tool files
   - [ ] Category toolset: src/tools/{category}/index.ts
   - [ ] New category only: toolset added to TOOLSETS in src/toolsets/index.ts
   - [ ] Test files co-located with tools
   - [ ] Mock fixtures in tests/fixtures/

5. Output two clearly labeled sections:

COMPLETED:
(List each checklist item that has already been done, with file paths)

REMAINING:
(List each checklist item still needed, with expected file paths)

FEATURE_SUMMARY:
(Brief description of what the in-progress feature appears to be, based on code analysis)
```

If the branch-analyzer finds existing work, present its findings to the user and ask if they want to continue from where it left off.

### Step 3: Parse Feature Request

Read `$ARGUMENTS` for the feature description. If insufficient detail, ask clarifying questions:

1. **Which ServiceNow API endpoint(s)?** — e.g., `/api/now/table/cmdb_ci`, `/api/now/cmdb/instance`
2. **New toolset category or extending existing?** — Check `src/toolsets/index.ts` for current toolset IDs (table, security, attachment, application, script_include, instance, service_portal, scripting, debugging, update_set)
3. **Per-instance routing?** — Default yes: tools take an optional `instanceUrl` (spread `instanceUrlProperty` from `src/tools/instanceUrlSchema.ts` into the inputSchema) and service functions wrap requests in `withAuthRetry(instanceUrl, fn)`
4. **How many tools?** — Helps determine agent parallelism in Phase 3
5. **Any special requirements?** — Pagination, reference resolution, HTML cleanup, etc.

Store the answers as the `FEATURE_SPEC`.

---

## Phase 1: Codebase Exploration (2 parallel agents)

Launch both agents **in parallel** in a single message. Read `.claude/skills/create-feature/references/project-rules.md` first, then inject its content into both agent prompts.

### Agent 1: pattern-finder

Description: `"find similar feature patterns"`

```
You are a pattern finder for Snowpass. Research only — do NOT edit files.

The user wants to build: {FEATURE_SPEC}

Find the closest reference implementation — read a tool + service from src/tools/table/ and
src/services/table/ (or the category closest to the feature, e.g. src/tools/service_portal/).

For the reference implementation, read these files completely:
1. One tool file (pick a simple one with GET + POST if available)
2. The service file it calls
3. The category index.ts
4. One test file from the same category

Output:
REFERENCE_FILES:
(List all file paths you read)

KEY_PATTERNS:
(Specific patterns observed: how URLs are built, how responses are shaped,
 how errors are handled, any reference resolution or special processing)

TOOL_RESPONSE_FORMAT:
(How the reference tool formats its response — JSON.stringify, createToolResponse, etc.)
```

### Agent 2: area-mapper

Description: `"map wiring points for new feature"`

```
You are a wiring mapper for Snowpass. Research only — do NOT edit files.

The user wants to add a new feature: {FEATURE_SPEC}
Category name: {category_name}
Toolset ID: {toolset_id}

Read these files and identify exact insertion points:
1. src/toolsets/index.ts — find where to add the import and the TOOLSETS entry (new category only)
2. src/tools/{category}/index.ts — the toolset whose `tools` array gets the new entries (existing category), or use an existing category index as the template
3. src/services/index.ts — find where to add the export line
(No edit to src/server/toolHandler.ts: it delegates to the registry.)

Output:
NEW_FILES_NEEDED:
(List of all new files to create, with full paths)

EXISTING_FILES_TO_MODIFY:
(For each file: path, line number, what to insert)

TOOLSET_REGISTRATION:
(Exact code for the toolset registration: import statement and TOOLSETS entry, new category only)
```

### After agents return

Read 3-5 key reference files the pattern-finder identified — these will inform the architecture phase. Present a brief summary to the user of what was found.

---

## Phase 2: Architecture Design (1 agent)

Launch **feature-architect Agent** (general-purpose, description: `"design {feature} architecture"`):

```
You are a feature architect for Snowpass. Do NOT edit files — design only.

{Inject full project-rules.md content here}

## Feature Specification
{FEATURE_SPEC}

## Reference Patterns (from Phase 1)
{pattern-finder output}

## Wiring Map (from Phase 1)
{area-mapper output}

## Branch Analysis (if any)
{branch-analyzer output, or "Starting fresh — no existing work"}

## Your Task

Design the complete feature implementation. For each tool:

1. **Tool definition**: name (snake_case), description, inputSchema (all properties + required)
2. **Handler signature**: function name, parameter types
3. **Service function**: name, parameters, API endpoint, HTTP method, URL construction
4. **Test plan**: what to test (definition, happy path, error cases)

Then provide:

IMPLEMENTATION_PLAN:

### Group A — Independent files (can be created in parallel)
For each file, specify:
- Full file path
- What it contains (brief)
- Dependencies on other new files (should be none for Group A)

### Group B — Wiring files (must happen after Group A)
For each existing file to modify:
- Full file path
- Exact changes needed (imports, toolset `tools` entries, TOOLSETS entry)

### Toolset Registration
- Toolset ID: {id}
- Description: {description}
- Default enabled: false

### Test Plan
For each tool:
- What mocks are needed
- Test cases (definition, happy path, error, edge cases)

ARCHITECTURE_SUMMARY:
(Brief human-readable summary for user approval)
```

**GATE**: Present the `ARCHITECTURE_SUMMARY` to the user and ask for approval before proceeding. If the user requests changes, update the plan and re-present.

---

## Phase 3: Implementation (parallel agents, then sequential wiring)

Read `.claude/skills/create-feature/references/project-rules.md` and inject its full content into every agent prompt below.

### Determine agent strategy

- **Small features (1-2 tools)**: Collapse all Group A + B into a single **full-implementer** agent.
- **Medium features (3-4 tools)**: Use Group A parallel + Group B sequential as described below.
- **Large features (5+ tools)**: Use Group A parallel (possibly split tool-implementer into 2) + Group B sequential.

### Group A — Parallel Agents

Launch all Group A agents **in parallel** in a single message:

#### Agent: service-implementer

Description: `"create {category} service files"`

```
You are a service implementer for Snowpass.

{Inject full project-rules.md content here}

## Architecture Spec
{Relevant section from architect output — service functions only}

## Reference Implementation
{Content of the reference service file from Phase 1}

## Your Task

Create these files:
{List of service files from the architecture plan}

Also create/update the service category index:
{Path to src/services/{category}/index.ts}

Follow the Service File Template from the project rules exactly.

IMPORTANT:
- All imports must use .js extensions
- Import config from "../../config/index.js" (relative paths, not aliases)
- Service functions take an optional `instanceUrl?: string` as the LAST parameter and wrap
  the request in withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => request(...))
  from "../../auth/withAuthRetry.js" — build the URL INSIDE the callback
- Import undici's request: import { request } from "undici"
- Declare Accept (and Content-Type on a body) on the request; credential headers are identity-only
- Check response.statusCode >= 400 for errors
- Log errors with logger and getErrorMessage
```

#### Agent: tool-implementer

Description: `"create {category} tool files"`

```
You are a tool implementer for Snowpass.

{Inject full project-rules.md content here}

## Architecture Spec
{Relevant section from architect output — tool definitions and handlers only}

## Reference Implementation
{Content of the reference tool file(s) from Phase 1}

## Your Task

Create these files:
{List of tool files from the architecture plan}

Also create the tool category index:
{Path to src/tools/{category}/index.ts}

Follow the Tool File Template from the project rules exactly.

IMPORTANT:
- Import services from "../../services/index.js" (the barrel export)
- Import logger from "../../utils/index.js"
- Tool names must be snake_case
- Handler functions must be camelCase with "handle" prefix
- Tool variable names must be camelCase with "Tool" suffix
- The tool array export must be camelCase with "Tools" suffix
- inputSchema must have type: "object", properties, and required array
```

#### Agent: fixture-creator

Description: `"create {category} mock fixtures"`

```
You are a test fixture creator for Snowpass.

{Inject full project-rules.md content here}

## Architecture Spec
{Tool definitions from architect output — need to know field shapes}

## Reference Fixtures
{Content of an existing fixture under tests/fixtures/, if one fits — otherwise follow the Mock Data Patterns section of the project rules}

## Your Task

Create: tests/fixtures/{category}MockData.ts

Include:
- Mock records with realistic ServiceNow sys_id format (32 hex chars)
- Reference field shapes where applicable: { display_value: string, value: string }
- Single record + array exports for each entity type
- A createMockResponse helper function
- Export everything as named exports

Follow the Mock Data Patterns from the project rules.
```

### Group B — Sequential Wiring Agent

After all Group A agents complete, launch **wiring-agent** (general-purpose, description: `"wire {category} into server"`):

```
You are a wiring agent for Snowpass. You connect newly created tools and services into the toolset registry.

{Inject full project-rules.md content here}

## Architecture Spec — Wiring Section
{Group B details from architect output}

## Files Created by Previous Agents
{List all files created in Group A with their exports}

## Your Task

Modify these existing files (READ each one first before editing):

1. **src/services/index.ts** — Add: export * from "./{category}/index.js";

2. **src/tools/{category}/index.ts** — Existing category: import each new `{tool}Entry` and add it to the toolset's `tools` array. (A new category's index.ts is created in Group A.)

3. **src/toolsets/index.ts** — New category only, two changes:
   a. Add import at top: import { {category}Toolset } from "@tools/{category}/index.js";
   b. Add it to the TOOLSETS array (the toolset's id, description and defaultEnabled live in its own index.ts)

Do NOT edit src/server/toolHandler.ts — it delegates to the registry, so there is no per-tool switch or import.

CRITICAL: Read each file completely before making edits. Match the exact style and ordering of existing entries.
```

---

## Phase 4: Test Writing (parallel agents)

Read `.claude/skills/create-feature/references/project-rules.md` and inject into agent prompts.

### Determine strategy

- **1-3 tools**: Single test-writer agent
- **4+ tools**: Split into 2 test-writer agents (half the tools each)

### Agent: test-writer

Description: `"write tests for {category} tools"`

```
You are a test writer for Snowpass.

{Inject full project-rules.md content here}

## Tool Files to Test
{Content of each tool file created in Phase 3}

## Mock Fixtures Available
{Content of the fixture file created in Phase 3}

## Reference Test
{Content of the reference test file from Phase 1}

## Your Task

Create a .test.ts file co-located with each tool file.

For each test file, follow this exact structure:

1. Import vi, describe, it, expect, beforeEach, Mock from "vitest"
2. Import AuthService from "../../auth/index.js"
3. vi.mock("undici", ...) — BEFORE any imports of code under test
4. vi.mock("../../config/index.js", ...) — BEFORE any imports of code under test
5. Import { request } from "undici" — AFTER mocks
6. Import the tool definition and handler — AFTER mocks
7. Create a createMockResponse helper (or import from fixtures)

Test categories:
- **Tool definition**: name is correct, description exists, required params listed
- **Happy path**: mock a successful API response, verify MCP response format
- **Error handling**: mock a 4xx/5xx response, verify error propagation
- **Edge cases**: empty results, missing optional params, etc.

IMPORTANT:
- vi.mock() calls MUST come before imports of the modules they mock
- Use relative paths in vi.mock(), matching the import paths in the source
- Call AuthService.resetInstance() in beforeEach
- Call vi.clearAllMocks() in beforeEach
- Cast request as Mock when setting up mock return values: (request as Mock)
- MOCK HYGIENE: every mockResolvedValueOnce must be consumed within the same test — unconsumed values leak FIFO into later tests and cause order-dependent failures. If a flow short-circuits before a queued call would fire, delete the queue. Prefer persistent mockResolvedValue set in beforeEach over long Once-chains
```

---

## Phase 5: Verification & Review

### Step 1: Run Tests

```bash
npm test
```

Examine the output carefully:
- If **all tests pass**: proceed to Step 3
- If **failures**: proceed to Step 2

### Step 2: Fix Failures (up to 3 retries)

For each retry, launch **fix-agent** (general-purpose, description: `"fix test failures"`):

```
You are a test fixer for Snowpass.

{Inject full project-rules.md content here}

## Test Failure Output
{Paste the npm test output here}

## Common Causes (check these first)
1. vi.mock() after import — move mocks before imports
2. Mock path doesn't match source import path
3. Missing .js extension in import
4. AuthService singleton not reset — add AuthService.resetInstance() to beforeEach
5. Mock response shape doesn't match what service expects
6. Entry missing from the category toolset's `tools` array, or a new toolset missing from TOOLSETS — src/toolsets/registry.test.ts catches this
7. Missing or invalid `telemetry` on the defineTool entry (a table-keyed `arg` must be in inputSchema.properties)
8. Unconsumed mockResolvedValueOnce queues leaking FIFO across tests — passes with `-t "<name>"` isolation but fails in full-file runs; remove stray queues or use persistent mockResolvedValue
9. vi.mock("fs")/"path" declared inside beforeEach — never applies after imports resolve; move to module top level
10. Import-shape mismatch — body uses fs.promises.readFile but file imports { promises as fs }; use import * as fs

Fix the failing tests. Read each failing file first, identify the root cause, and make targeted fixes.
```

After the fix-agent completes, run `npm test` again. Repeat up to 3 times.

If tests still fail after 3 retries, present the failures to the user and ask for guidance.

### Step 3: Format Code

```bash
npm run format
```

### Step 4: Code Review

Launch **code-reviewer Agent** (`feature-dev:code-reviewer`, description: `"review {category} implementation"`):

```
Review the following newly created/modified files for Snowpass:

{List all files created and modified during this session}

Check for:
1. Missing wiring — every tool has a defineTool entry with telemetry, listed in its category toolset, and the toolset is in TOOLSETS
2. Naming convention violations — snake_case for MCP names, camelCase for functions
3. Import path issues — .js extensions, relative paths in tests, barrel imports in tools
4. Security — no hardcoded credentials, input validation present
5. Error handling — errors logged with context, user-friendly messages returned
6. Consistency — new code matches style of existing codebase
7. Missing test coverage — every tool has at least definition + happy path + error tests
```

If the reviewer reports issues, fix them and re-run `npm test`.

### Step 5: Final Summary

Present a completion checklist to the user:

```
## Feature Implementation Complete

### Files Created
- [ ] src/services/{category}/{file}.ts
- [ ] src/services/{category}/index.ts
- [ ] src/tools/{category}/{file}.ts
- [ ] src/tools/{category}/index.ts
- [ ] src/tools/{category}/{file}.test.ts
- [ ] tests/fixtures/{category}MockData.ts

### Files Modified
- [ ] src/services/index.ts — added re-export
- [ ] src/tools/{category}/index.ts — added {N} entries to the toolset's `tools` array
- [ ] src/toolsets/index.ts — registered toolset "{toolset_id}" in TOOLSETS (new category only)

### Verification
- [ ] npm test — all tests passing
- [ ] npm run format — code formatted
- [ ] Code review — no issues found
- [ ] Registry integrity test (src/toolsets/registry.test.ts) — passing

### Usage
Enable with: SNOWPASS_TOOLSETS=table,{toolset_id}
Or: SNOWPASS_TOOLSETS=all
```

---

## Workflow Rules

1. **Gate at Phase 2**: Always confirm architecture with user before implementation — never proceed to Phase 3 without explicit approval
2. **Maximize parallelism**: Phase 1 (2 agents), Phase 3 Group A (up to 3 agents), Phase 4 (1-2 agents) — use single messages with multiple Agent tool calls
3. **Inject project-rules.md**: Every implementation agent's prompt MUST include the full content of `.claude/skills/create-feature/references/project-rules.md` — read the file and paste its content into the prompt
4. **Adaptive sizing**: Small features (1-2 tools) → collapse Phase 3 into single agent, single test-writer. Large features (5+ tools) → full parallel breakdown, possibly split tool-implementer
5. **Never skip wiring**: The wiring agent (Phase 3 Group B) is mandatory — this is the most common source of bugs. A tool missing from its toolset's `tools` array is never listed or callable
6. **Always run tests**: `npm test` in Phase 5 is non-negotiable — `src/toolsets/registry.test.ts` checks unique tool names, valid toolset ids and declared telemetry
7. **Resume partial work**: If Phase 0 detects existing changes, present the branch-analyzer output and skip completed steps. Ask the user what to continue with
8. **Final checklist**: Always present the completion summary with all files created/modified
9. **Subagents do the heavy lifting**: Keep the main context window clean — delegate file reads, writes, and complex analysis to agents
10. **Read before edit**: Every agent that modifies existing files must read the file completely before making changes
