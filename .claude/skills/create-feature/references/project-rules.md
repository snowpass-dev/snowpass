# Snowpass — Project Development Rules

Comprehensive reference injected into every feature-creation agent so they can write
correct, wiring-complete code without exploring the codebase themselves.

---

## 1. Project Overview

| Setting | Value |
|---------|-------|
| Language | TypeScript (strict mode) |
| Target | ES2022 |
| Module system | NodeNext (ESM) |
| Import extensions | Always `.js` (even for `.ts` sources) |
| HTTP client | `undici` (`request`) |
| Test framework | Vitest (`fileParallelism: false`) |
| Formatting | Prettier via `npm run format` |

### Path Aliases

Resolved at build time by `tsc-alias`. Use in source, never in tests.

| Alias | Maps to |
|-------|---------|
| `@utils/` | `src/utils/` |
| `@services/` | `src/services/` |
| `@tools/` | `src/tools/` |
| `@auth/` | `src/auth/` |
| `@config/` | `src/config/` |
| `@server/` | `src/server/` |

In **test files**, use relative paths (`../../config/index.js`), not aliases.

---

## 2. Architecture Map

```
src/index.ts                          # Entry point — validates config, starts server
  └─ src/server/index.ts              # Creates MCP server, registers handlers
       └─ src/server/toolHandler.ts   # ListTools + CallTool — delegates to the toolset registry
```

### Key singletons & wrappers

- **withAuthRetry** — `withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => request(...))` from `src/auth/withAuthRetry.js` — the standard way a service function makes a request. Resolves credentials (browser-SSO capture per origin, or the startup AuthService fallback when `instanceUrl` is undefined and SNOWPASS_AUTH_TYPE is basic/token/oauth) and handles the bounded 401 recovery.
- **AuthService** — `AuthService.getInstance().getAuthHeaders()` — the credentialed startup fallback (basic/token/oauth); services normally never call it directly, `withAuthRetry` does.
- **SNOWPASS_CONFIG** — `import { SNOWPASS_CONFIG } from "../../config/index.js"` — `{ baseUrl, auth, ... }`

### Tool registration flow

1. Tool file `src/tools/{category}/{toolFile}.ts` exports definition, handler and one `defineTool({ definition, handle, telemetry })` entry
2. The entry is added to the `tools` array of the category toolset in `src/tools/{category}/index.ts`
3. A new category's toolset is added to `TOOLSETS` in `src/toolsets/index.ts`

Listing, dispatch, the disabled-tool message and telemetry all come from the entry. There is no switch or per-tool registration in `toolHandler.ts`.

---

## 3. Tool File Template

```typescript
/**
 * {ToolDescription} Tool
 */
import { Tool } from "@modelcontextprotocol/server";
import { myServiceFunction } from "../../services/index.js";
import { logger } from "../../utils/index.js";
import { defineTool } from "../../toolsets/types.js";

/**
 * Tool definition for {description}
 */
export const myFeatureTool: Tool = {
	name: "my_feature_name",
	description: "Clear, concise description of what this tool does",
	inputSchema: {
		type: "object",
		properties: {
			param1: {
				type: "string",
				description: "Description of param1"
			},
			param2: {
				type: "number",
				description: "Description of param2"
			}
		},
		required: ["param1"]
	}
};

/**
 * Handle the my_feature_name tool
 */
export async function handleMyFeature(args: { param1: string; param2?: number }) {
	const { param1, param2 } = args;
	logger.info("Doing my feature", { param1, param2 });

	const result = await myServiceFunction(param1, param2);

	return {
		content: [
			{
				type: "text",
				text: JSON.stringify(result, null, 2)
			}
		]
	};
}

export const myFeatureEntry = defineTool({
	definition: myFeatureTool,
	handle: handleMyFeature,
	// { kind: "table", arg } | { kind: "fixed", key } | { kind: "none" }
	telemetry: { kind: "table", arg: "param1" }
});
```

`handle` receives `(args, ctx)`; use `ctx.server` / `ctx.clientCapabilities` for elicitation or sampling, never a module-level server. Add `requiresSampling: true` to the entry if the handler needs MCP sampling. A `table` telemetry `arg` must exist in `inputSchema.properties`.

### Error handling in tool handlers

For simple tools, let errors propagate — the registry dispatch in `toolHandler.ts` catches them.
For tools needing custom error messages, use `createToolResponse`:

```typescript
import { createToolResponse } from "../../utils/index.js";

// Success
return createToolResponse(result);

// Error (sets isError: true automatically)
return createToolResponse(null, `Failed to fetch record: ${getErrorMessage(error)}`);
```

---

## 4. Service File Template

```typescript
/**
 * {Category} API operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/withAuthRetry.js";

/**
 * Description of what this function does
 *
 * @param table - The table name
 * @param instanceUrl - Optional target instance origin; omitted = startup instance
 * @returns The API response data
 */
export async function getMyData(
	table: string,
	params?: Record<string, string>,
	instanceUrl?: string
) {
	try {
		const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			// Build the URL INSIDE the callback so a retry rebuilds it with a fresh context
			const url = new URL(`/api/now/table/${table}`, baseUrl);
			if (params) {
				Object.entries(params).forEach(([key, value]) => {
					url.searchParams.append(key, value);
				});
			}
			return request(url.toString(), {
				method: "GET",
				headers: {
					// Credential headers are identity-only (Cookie, X-UserToken);
					// every request declares its own content negotiation.
					...authHeaders,
					Accept: "application/json"
				}
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`ServiceNow API error: ${response.statusCode}`);
		}

		const data = (await response.body.json()) as any;
		return data.result;
	} catch (error) {
		logger.error("Request failed", { table, error: getErrorMessage(error) });
		throw error;
	}
}
```

---

## 5. Category Index Template

```typescript
/**
 * {Category} Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { myFeatureEntry } from "./myFeature.js";
import { anotherEntry } from "./another.js";

export const categoryToolset: Toolset = {
	id: "{toolset_id}",
	description: "{description}",
	defaultEnabled: false,
	tools: [myFeatureEntry, anotherEntry]
};
```

---

## 6. Test File Template

```typescript
/**
 * {toolName} tool unit tests
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// ── Mocks MUST come before imports of modules that use them ──

vi.mock("undici", () => ({
	request: vi.fn()
}));

vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: { type: "basic" }
	}
}));

// ── Now import the code under test ──

import { request } from "undici";
import { myFeatureTool, handleMyFeature } from "./myFeature.js";

// Helper: create a mock undici response
function createMockResponse(body: unknown, statusCode = 200, headers = {}) {
	return {
		statusCode,
		headers: { "content-type": "application/json", ...headers },
		body: { json: vi.fn().mockResolvedValue(body) }
	};
}

describe("myFeature tool", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("tool definition", () => {
		it("should have the correct name", () => {
			expect(myFeatureTool.name).toBe("my_feature_name");
		});

		it("should have a description", () => {
			expect(myFeatureTool.description).toBeDefined();
		});

		it("should require param1", () => {
			expect(myFeatureTool.inputSchema.required).toContain("param1");
		});
	});

	describe("handleMyFeature", () => {
		it("should return data in MCP response format", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ result: { key: "value" } })
			);

			const result = await handleMyFeature({ param1: "test" });

			expect(result).toHaveProperty("content");
			expect(result.content[0]).toHaveProperty("type", "text");
		});

		it("should throw on API error", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ error: "Not found" }, 404)
			);

			await expect(handleMyFeature({ param1: "test" })).rejects.toThrow();
		});
	});
});
```

### Mock hygiene (mandatory — order-dependent failures come from violating these)

- Every `mockResolvedValueOnce`/`mockReturnValueOnce`/`mockRejectedValueOnce` is a FIFO slot
  shared by all tests in the file. An unconsumed slot from an earlier test is silently consumed
  by a later one → cascade failures. **Every queued value must be consumed within its own
  test**; if the flow short-circuits before the call, delete the queue.
- Prefer persistent `mockResolvedValue`/`mockImplementation` set in `beforeEach` over long
  Once-chains.
- `vi.mock()` at module top level only — never inside hooks or tests.
- Match import shape to body usage: body says `fs.promises.readFile` ⇒ `import * as fs`.
- If source reads a mocked fn twice in one expression (condition + template), use persistent
  `mockReturnValue`, not Once.
- Signature of a leak: test passes with `-t "<name>"` isolation but fails in full-file run.

### Per-instance test variant — mock the credential layer, never a real browser

```typescript
// When testing a service/tool that passes instanceUrl, mock the capture engine
// so no test can ever launch a browser:
vi.mock("../../auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn().mockResolvedValue({
		instanceUrl: "https://test.service-now.com",
		token: "mock-token",
		cookie: "mock-cookie",
		generationId: "gen-1",
		capturedAt: new Date().toISOString()
	}),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));
// If the test touches the metadata store, set SNOWPASS_STATE_DIR to a mkdtemp dir and
// call resetMetadataCache() from ../../auth/localCredentialStore.js in beforeEach.
```

---

## 7. Mock Data Patterns

```typescript
// ServiceNow sys_id: 32 hex characters
const MOCK_SYS_ID = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";

// Reference field shape
const refField = {
	display_value: "Human-readable name",
	value: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"
};

// Export single + array variants
export const mockRecord = { sys_id: MOCK_SYS_ID, short_description: "Test" };
export const mockRecords = [mockRecord];

// Mock response helper
export function createMockResponse(result: unknown, statusCode = 200) {
	return {
		statusCode,
		headers: { "content-type": "application/json" },
		body: { json: vi.fn().mockResolvedValue({ result }) }
	};
}
```

---

## 8. Wiring Checklist

Every new feature MUST complete all applicable steps:

| # | File | Action |
|---|------|--------|
| 1 | `src/services/{category}/{serviceFn}.ts` | Create service function(s) |
| 2 | `src/services/{category}/index.ts` | Create or update — re-export service functions |
| 3 | `src/services/index.ts` | Add `export * from "./{category}/index.js";` |
| 4 | `src/tools/{category}/{toolFile}.ts` | Create tool definition + handler + `defineTool` entry (with telemetry) |
| 5 | `src/tools/{category}/index.ts` | Create or update — the category toolset, listing the entries in its `tools` array |
| 6 | `src/toolsets/index.ts` | New category only: add the toolset to `TOOLSETS` |
| 7 | `src/tools/{category}/{tool}.test.ts` | Create test file (co-located with tool) |
| 8 | `tests/fixtures/{category}MockData.ts` | Create mock data fixtures (if needed) |
| 9 | Run `npm test` | `src/toolsets/registry.test.ts` checks unique names, valid toolset ids and declared telemetry |

### Extending an existing category

If adding tools to an existing category (e.g., adding a tool to `table`), skip steps 2-3 index creation and step 6 toolset registration (already registered). Still must add the new entry to the existing toolset's `tools` array (step 5).

---

## 9. Naming Conventions

| Element | Convention | Example |
|---------|-----------|---------|
| Tool file | camelCase | `getTableData.ts` |
| MCP tool name | snake_case | `get_table_data` |
| Handler function | camelCase, `handle` prefix | `handleGetTableData` |
| Tool variable | camelCase, `Tool` suffix | `tableDataTool` |
| Tool array | camelCase, `Tools` suffix | `tableTools` |
| Service function | camelCase | `getTableRecords` |
| Directory | snake_case | `script_include` |
| Toolset ID | snake_case | `service_portal` |

---

## 10. Auth Pattern

One pattern for every service function: accept an optional `instanceUrl?: string` as the **last**
parameter and route the request through `withAuthRetry` (see the Service File Template in §4).

```typescript
import { withAuthRetry } from "../../auth/withAuthRetry.js";

const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
	const url = new URL(path, baseUrl); // built inside the callback
	return request(url.toString(), {
		method: "GET",
		headers: { ...authHeaders, Accept: "application/json" }
	});
});
```

- `instanceUrl` set → the origin-keyed browser-SSO credential store (silent capture, interactive
  login window when needed, bounded 401 recovery).
- `instanceUrl` undefined → the startup instance: the same store when `SNOWPASS_AUTH_TYPE=browser`
  (default), or `AuthService` (basic/token/oauth) with no retry wrapper.
- Tools expose the parameter by spreading `instanceUrlProperty` from
  `src/tools/instanceUrlSchema.ts` into `inputSchema.properties`.

---

## 11. Common Pitfalls

1. **vi.mock() MUST come before imports** — Vitest hoists mocks, but the mock factory runs before imports only if declared first. Put all `vi.mock()` calls at the top of the test file, before any `import` of the module under test.

2. **Mock path must match source import exactly** — If the tool imports `../../config/index.js`, the mock must target `../../config/index.js`, not `@config/index.js`.

3. **`.js` extensions everywhere** — All imports in source files must end with `.js`. Missing extensions cause runtime failures.

4. **AuthService.resetInstance() in tests** — Call in `beforeEach` to prevent singleton state leaking between tests.

5. **fileParallelism: false** — Tests run sequentially because AuthService is a singleton. Do not change this.

6. **createToolResponse(null, msg) for errors** — Passing `null` as first arg with a string second arg returns `{ content: [...], isError: true }`.

7. **Toolset registration** — A new category's toolset must be added to `TOOLSETS` in `src/toolsets/index.ts`; an entry missing from its toolset's `tools` array is never listed or dispatched.

8. **Telemetry declaration** — Every `defineTool` entry needs `telemetry`; a `{ kind: "table", arg }` `arg` must be a key of `inputSchema.properties`. `registry.test.ts` catches both.

9. **Service imports in tool files** — Import from `../../services/index.js` (the barrel), not from deep service paths. This keeps tool files decoupled from service internals.

10. **Logger import** — `import { logger } from "../../utils/index.js"` — always available, no setup needed.

11. **Unconsumed `mockResolvedValueOnce` leaks FIFO across tests** — passes with `-t` isolation, fails in full-file runs. Remove stray queues or use persistent mocks (see Mock hygiene in §6).

12. **`vi.mock("fs")`/`vi.mock("path")` inside `beforeEach` never applies** — imports already resolved by then; declare at module top level.

13. **Import-shape mismatch** — test body accessing `fs.promises.readFile` needs `import * as fs from "fs"`, not `import { promises as fs }`.

14. **Globally mocked modules are uncoverable** — `tests/setup.ts` mocks `utils/logger.js` and `mcpTelemetryService.js`, so those source files execute zero statements in tests. Exempt them from coverage targets.

15. **Coverage command recipe** — `npx vitest run --coverage --coverage.reporter=text --coverage.reportOnFailure`; the text reporter is silent on failing suites otherwise. Coverage bar for this repo: ≥85% statements/lines/functions.
