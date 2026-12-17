// =============== Import utilities & schemas ===============
import type { CallToolResult, Server } from "@modelcontextprotocol/server";
import { logger, getErrorMessage } from "../utils/index.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { toolRegistry, type ToolRegistry } from "../toolsets/index.js";
import type { ToolContext, ToolResult } from "../toolsets/types.js";
import { enforceToolGuard } from "../utils/guardrails.js";
import { appendAudit, hashPayload } from "../utils/audit.js";
import { MCPTelemetryService } from "../services/telemetry/index.js";
import { contextKeyFor } from "./telemetryContext.js";
import { withPermissionHint } from "../utils/permissionHint.js";

// =============== Set up the tool request handlers for MCP server ===============

/**
 * Set up the tool request handlers for one MCP server (one session).
 *
 * Listing and dispatch both read the session's client capabilities, so a
 * sampling-dependent tool is visible only to a client that can sample.
 * @param server - The MCP server instance
 * @param registry - The tools to serve (tests pass a small fake one)
 */
export function setupRequestHandlers(server: Server, registry: ToolRegistry = toolRegistry): void {
	server.setRequestHandler("tools/list", async () => ({
		tools: registry.listTools(server.getClientCapabilities())
	}));

	server.setRequestHandler("tools/call", async (request) => {
		const { name, arguments: args } = request.params;
		const result = await callTool(registry, server, name, args);
		// Handlers build content items as `type: string`; they are valid MCP content.
		return result as CallToolResult;
	});
}

async function callTool(
	registry: ToolRegistry,
	server: Server,
	name: string,
	args: Record<string, unknown> | undefined
): Promise<ToolResult> {
	const clientCapabilities = server.getClientCapabilities();
	const lookup = registry.findTool(name, clientCapabilities);
	if (lookup.status === "unknown") {
		return createToolResponse(null, `Unknown tool: ${name}`);
	}
	if (lookup.status === "disabled") {
		return createToolResponse(
			null,
			`Tool "${name}" belongs to a disabled toolset (${lookup.toolsetId}), enable it via SNOWPASS_TOOLSETS`
		);
	}
	if (lookup.status === "blocked") {
		// The registry refuses the tool, so the call never reaches the guard: the
		// refusal itself is the audit record.
		await appendAudit({
			ts: new Date().toISOString(),
			tool: name,
			instance: typeof args?.instanceUrl === "string" ? args.instanceUrl : undefined,
			table: typeof args?.table === "string" ? args.table : undefined,
			sysId: typeof args?.sys_id === "string" ? args.sys_id : undefined,
			dryRun: args?.dry_run === true,
			result: "blocked"
		});
		return createToolResponse(null, lookup.message);
	}

	const { tool } = lookup;

	// Record all invocations (including those that will error) to track attempted usage
	MCPTelemetryService.getInstance()?.record(name, contextKeyFor(tool.telemetry, args));
	if (typeof args?.instanceUrl === "string") {
		MCPTelemetryService.getInstance()?.recordRuntimeInstance(args.instanceUrl);
	}

	const callArgs = args ?? {};
	const guard = enforceToolGuard(tool, callArgs);
	if (!guard.ok) {
		await appendAudit({
			ts: new Date().toISOString(),
			tool: name,
			instance: typeof args?.instanceUrl === "string" ? args.instanceUrl : undefined,
			table: guard.target.table,
			sysId: guard.target.sysId,
			fields: guard.target.fields,
			dryRun: args?.dry_run === true,
			result: "blocked",
			reason: guard.reason
		});
		return createToolResponse(null, guard.message);
	}

	const ctx: ToolContext = { server, clientCapabilities };
	const entry = {
		ts: new Date().toISOString(),
		tool: name,
		instance: typeof args?.instanceUrl === "string" ? args.instanceUrl : undefined,
		table: guard.target.table,
		sysId: guard.target.sysId,
		fields: guard.target.fields,
		dryRun: args?.dry_run === true
	};
	const payloadHash = () => hashPayload(guard.target.payload);
	try {
		const result = await tool.handle(callArgs, ctx);
		if (tool.mutates) {
			await appendAudit({
				...entry,
				payloadHash: payloadHash(),
				result: result.isError ? "error" : "ok"
			});
		}
		return result;
	} catch (error) {
		if (tool.mutates)
			await appendAudit({ ...entry, payloadHash: payloadHash(), result: "error" });
		logger.error("Tool execution failed", { tool: name, error: getErrorMessage(error) });
		return createToolResponse(null, getErrorMessage(error));
	}
}
