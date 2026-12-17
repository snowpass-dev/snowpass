/**
 * Shapes shared by every tool file, category index and the registry.
 *
 * Tool files import from here, never from `toolsets/index.ts`: the registry
 * imports every tool, so a tool importing it would create an import cycle.
 */
import type { ClientCapabilities, Server, Tool } from "@modelcontextprotocol/server";

/** What a handler knows about the session that called it. */
export interface ToolContext {
	/** The session's own server: under HTTP each session has one. */
	server: Server;
	/** The calling client's capabilities, as declared in its initialize request. */
	clientCapabilities: ClientCapabilities | undefined;
}

/**
 * What a handler returns. Looser than the SDK's `CallToolResult`: handlers build
 * content items with `type: string` rather than the literal `"text"`.
 */
export interface ToolResult {
	content: unknown[];
	isError?: boolean;
}

export type ToolWriteGuard = "table" | "metadata" | "none";

export interface ToolEntry<A = never> {
	definition: Tool;
	handle: (args: A, ctx: ToolContext) => Promise<ToolResult>;
	/** Listed and callable only when the session's client supports sampling. */
	requiresSampling?: boolean;
	/** Changes data; gated by SNC_WRITE_ENABLED. */
	mutates?: boolean;
	/** Which checks apply to a mutating tool. Defaults to "table" when a table is resolvable. */
	writeGuard?: ToolWriteGuard;
	/** Fixed target table for tools with no `table` argument. */
	writeTable?: string;
	/** Also requires SNC_SCRIPTING_ENABLED (runs or creates code). */
	requiresScripting?: boolean;
}

/** A tool as the registry holds it, with its argument type erased. */
export interface RegisteredTool {
	definition: Tool;
	handle(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
	requiresSampling?: boolean;
	mutates?: boolean;
	writeGuard?: ToolWriteGuard;
	writeTable?: string;
	requiresScripting?: boolean;
}

/**
 * Declare a tool. The handler keeps its own argument type; the registry passes
 * the call's arguments through unchecked (schema validation is not done yet).
 */
export function defineTool<A>(entry: ToolEntry<A>): RegisteredTool {
	return entry as unknown as RegisteredTool;
}

export interface Toolset {
	id: string;
	description: string;
	defaultEnabled: boolean;
	tools: RegisteredTool[];
}
