// Dumps the live tool registry to scripts/site/tools.json for build.py.
// Usage (from repo root): npx tsx scripts/site/dump-tools.mts && python3 scripts/site/build.py
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOOLSETS } from "../../src/toolsets/index.ts";

const out = TOOLSETS.map((ts) => ({
	id: ts.id,
	description: ts.description,
	defaultEnabled: ts.defaultEnabled,
	tools: ts.tools.map((t) => ({
		name: t.definition.name,
		description: t.definition.description,
		mutates: !!t.mutates,
		requiresScripting: !!t.requiresScripting,
		requiresSampling: !!t.requiresSampling,
		params: Object.keys((t.definition.inputSchema as any)?.properties ?? {}),
		required: (t.definition.inputSchema as any)?.required ?? []
	}))
}));
writeFileSync(
	fileURLToPath(new URL("./tools.json", import.meta.url)),
	JSON.stringify(out, null, 1)
);
