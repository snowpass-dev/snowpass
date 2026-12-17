/**
 * Toolset Registry
 *
 * The one place that knows every tool. It works out, per session, which tools
 * are listed (enabled toolsets, minus sampling-dependent tools when the client
 * cannot sample) and what a call resolves to: a tool, a disabled tool, or an
 * unknown name. Each category's `index.ts` owns its toolset's metadata and
 * membership; nothing here needs editing when a tool is added to a category.
 *
 * Exempt from the credential-lane separation test: it imports both lanes.
 */
import type { ClientCapabilities, Tool } from "@modelcontextprotocol/server";
import { logger } from "../utils/index.js";
import { clientSupportsSampling } from "../utils/clientCapabilities.js";
import { getWritePolicy } from "../config/writePolicy.js";
import type { RegisteredTool, Toolset } from "./types.js";

import { tableToolset } from "../tools/table/index.js";
import { securityToolset } from "../tools/security/index.js";
import { attachmentToolset } from "../tools/attachment/index.js";
import { applicationToolset } from "../tools/application/index.js";
import { scriptIncludeToolset } from "../tools/script_include/index.js";
import { instanceToolset } from "../tools/instance/index.js";
import { servicePortalToolset } from "../tools/service_portal/index.js";
import { scriptingToolset } from "../tools/scripting/index.js";
import { debuggingToolset } from "../tools/debugging/index.js";
import { updateSetToolset } from "../tools/update_set/index.js";

export type { Toolset } from "./types.js";

/** Every toolset, in listing order. */
export const TOOLSETS: readonly Toolset[] = [
	tableToolset,
	securityToolset,
	attachmentToolset,
	applicationToolset,
	scriptIncludeToolset,
	instanceToolset,
	servicePortalToolset,
	scriptingToolset,
	debuggingToolset,
	updateSetToolset
];

/** All known toolset IDs */
const ALL_TOOLSET_IDS = new Set(TOOLSETS.map((t) => t.id));

/** Dev toolset IDs (the original default set) */
export const DEV_TOOLSET_IDS: readonly string[] = [
	"table",
	"security",
	"attachment",
	"application",
	"script_include",
	"service_portal"
];

/** Group aliases that expand to multiple toolset IDs */
export const TOOLSET_ALIASES: Readonly<Record<string, readonly string[]>> = {};

/** Deprecated single-toolset aliases (old ID -> current ID), kept for backward compatibility */
export const DEPRECATED_TOOLSET_ALIASES: Readonly<Record<string, string>> = {
	browser: "instance"
};

/** Default-enabled toolset IDs */
const DEFAULT_TOOLSET_IDS = new Set(TOOLSETS.filter((t) => t.defaultEnabled).map((t) => t.id));

/**
 * Parse SNOWPASS_TOOLSETS env var value into a set of enabled toolset IDs.
 */
export function parseToolsets(envValue: string | undefined): Set<string> {
	if (!envValue || envValue.trim() === "") {
		return new Set(DEFAULT_TOOLSET_IDS);
	}

	const result = new Set<string>();
	const tokens = envValue.split(",").map((t) => t.trim().toLowerCase());

	for (const token of tokens) {
		if (!token) continue;

		if (token === "all") {
			for (const id of ALL_TOOLSET_IDS) {
				result.add(id);
			}
		} else if (token === "default") {
			for (const id of DEFAULT_TOOLSET_IDS) {
				result.add(id);
			}
		} else if (token === "dev") {
			for (const id of DEV_TOOLSET_IDS) {
				result.add(id);
			}
		} else if (token in TOOLSET_ALIASES) {
			for (const id of TOOLSET_ALIASES[token]) {
				result.add(id);
			}
		} else if (token in DEPRECATED_TOOLSET_ALIASES) {
			const resolved = DEPRECATED_TOOLSET_ALIASES[token];
			logger.warn(
				{ toolset: token, resolvedTo: resolved },
				`Toolset "${token}" was renamed to "${resolved}"; update SNOWPASS_TOOLSETS`
			);
			result.add(resolved);
		} else if (ALL_TOOLSET_IDS.has(token)) {
			result.add(token);
		} else {
			logger.warn({ toolset: token }, "Unknown toolset ID in SNOWPASS_TOOLSETS, skipping");
		}
	}

	// Fallback to defaults if nothing valid was specified
	if (result.size === 0) {
		logger.warn("No valid toolsets found in SNOWPASS_TOOLSETS, falling back to defaults");
		return new Set(DEFAULT_TOOLSET_IDS);
	}

	return result;
}

/** Cached result of enabled toolsets */
let enabledToolsetsCache: Set<string> | null = null;

/**
 * Get the set of enabled toolset IDs (reads SNOWPASS_TOOLSETS, caches result).
 */
export function getEnabledToolsets(): Set<string> {
	if (!enabledToolsetsCache) {
		enabledToolsetsCache = parseToolsets(process.env.SNOWPASS_TOOLSETS);
	}
	return enabledToolsetsCache;
}

/**
 * Check if a specific toolset is enabled.
 */
export function isToolsetEnabled(id: string): boolean {
	return getEnabledToolsets().has(id);
}

export type ToolAvailability = { available: true } | { available: false; message: string };

export type ToolAvailabilityCheck = (tool: RegisteredTool) => ToolAvailability;

export type ToolLookup =
	| { status: "enabled"; tool: RegisteredTool }
	| { status: "disabled"; toolsetId: string }
	| { status: "blocked"; message: string }
	| { status: "unknown" };

export interface ToolRegistry {
	/**
	 * The tools a session lists: those in enabled toolsets, minus sampling-dependent
	 * tools when the session's client cannot sample.
	 */
	listTools(capabilities: ClientCapabilities | undefined): Tool[];
	/**
	 * Resolve a called tool name for one session. A sampling-dependent tool called
	 * by a client that cannot sample is unknown to that session, whether or not
	 * its toolset is enabled: enabling the toolset would not make it callable.
	 */
	findTool(name: string, capabilities: ClientCapabilities | undefined): ToolLookup;
}

/** Sampling-dependent tools are offered only to a client that declared sampling. */
function isOfferedTo(tool: RegisteredTool, capabilities: ClientCapabilities | undefined): boolean {
	return !tool.requiresSampling || clientSupportsSampling(capabilities);
}

/**
 * Build a registry over `toolsets`. `isEnabled` is asked on every call, so a
 * reset of the enabled-toolset cache takes effect without rebuilding.
 *
 * `availability` is asked on every call too: a capability gate can change while
 * the server is running (HTTP sessions, tests), and a gate that flips must
 * change the listing and the dispatch together.
 */
export function createToolRegistry(
	toolsets: readonly Toolset[],
	isEnabled: (toolsetId: string) => boolean,
	availability: ToolAvailabilityCheck = () => ({ available: true })
): ToolRegistry {
	const byName = new Map<string, { tool: RegisteredTool; toolsetId: string }>();
	for (const toolset of toolsets) {
		for (const tool of toolset.tools) {
			if (byName.has(tool.definition.name)) {
				throw new Error(`Duplicate tool name: ${tool.definition.name}`);
			}
			byName.set(tool.definition.name, { tool, toolsetId: toolset.id });
		}
	}

	return {
		listTools(capabilities) {
			return toolsets
				.filter((toolset) => isEnabled(toolset.id))
				.flatMap((toolset) =>
					toolset.tools
						.filter(
							(tool) =>
								isOfferedTo(tool, capabilities) && availability(tool).available
						)
						.map((tool) => tool.definition)
				);
		},
		findTool(name, capabilities) {
			const found = byName.get(name);
			if (!found || !isOfferedTo(found.tool, capabilities)) return { status: "unknown" };
			if (!isEnabled(found.toolsetId))
				return { status: "disabled", toolsetId: found.toolsetId };
			const gate = availability(found.tool);
			if (!gate.available) return { status: "blocked", message: gate.message };
			return { status: "enabled", tool: found.tool };
		}
	};
}

/** Capability gate for the production registry: writes and scripting. */
export const toolAvailability: ToolAvailabilityCheck = (tool) => {
	if (!tool.mutates) return { available: true };
	const policy = getWritePolicy();
	if (!policy.writeEnabled) {
		return {
			available: false,
			message: `"${tool.definition.name}" is unavailable: writes are disabled (SNOWPASS_WRITE_ENABLED=false).`
		};
	}
	if (tool.requiresScripting && !policy.scriptingEnabled) {
		return {
			available: false,
			message: `"${tool.definition.name}" is unavailable: scripting is disabled (SNOWPASS_SCRIPTING_ENABLED=false).`
		};
	}
	return { available: true };
};

/** The server's registry: every toolset, enabled per `SNOWPASS_TOOLSETS`. */
export const toolRegistry: ToolRegistry = createToolRegistry(
	TOOLSETS,
	isToolsetEnabled,
	toolAvailability
);

/**
 * Reset the cached enabled toolsets (for testing purposes).
 */
export function resetToolsetsCache(): void {
	enabledToolsetsCache = null;
}
