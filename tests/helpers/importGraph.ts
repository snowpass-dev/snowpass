/**
 * A static, name-level import graph of `src/` for wiring tests.
 *
 * File-level reachability is useless here: every module imports the `auth` or
 * `services` barrels, and both credential lanes live in the same auth modules,
 * so "reaches withAuthRetry.ts" says nothing about which lane a module uses.
 * Instead, every *named* import is resolved through barrels (`export *`,
 * `export { … } from`) to the concrete module that defines the name, and edges
 * point there. Namespace, default, side-effect and dynamic imports cannot be
 * resolved by name, so they conservatively edge to the target and every module
 * it re-exports.
 *
 * Limits, stated so the tests built on this never claim more:
 * - It is regex-based over comment-stripped source, not a TypeScript program;
 *   exotic syntax (computed re-exports, `export =`) is not understood.
 * - Type-only imports (`import type`, inline `type X`) are ignored: they have no
 *   runtime effect.
 * - It sees imports, not data flow: a function handed around as a value, or a
 *   module reached through dependency injection, is invisible.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const SRC = resolve(process.cwd(), "src");

const ALIASES: Record<string, string> = {
	"@auth/": "auth/",
	"@config/": "config/",
	"@prompts/": "prompts/",
	"@resources/": "resources/",
	"@server/": "server/",
	"@services/": "services/",
	"@tools/": "tools/",
	"@utils/": "utils/"
};

interface NamedSpecifier {
	imported: string;
	exported: string;
}

interface ImportRecord {
	target: string;
	/** Null for namespace/default/side-effect/dynamic imports. */
	names: NamedSpecifier[] | null;
}

interface ReExport {
	target: string;
	/** Null for `export * from`. */
	names: NamedSpecifier[] | null;
}

export interface ModuleInfo {
	file: string;
	imports: ImportRecord[];
	reExports: ReExport[];
	localExports: Set<string>;
}

export interface Resolved {
	file: string;
	name: string;
}

function stripComments(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split("\n")
		.filter((line) => !line.trim().startsWith("//"))
		.join("\n");
}

function resolveSpecifier(fromFile: string, spec: string): string | null {
	let base: string | null = null;
	if (spec.startsWith(".")) {
		base = resolve(dirname(fromFile), spec);
	} else {
		const alias = Object.keys(ALIASES).find((prefix) => spec.startsWith(prefix));
		if (alias) base = join(SRC, ALIASES[alias], spec.slice(alias.length));
	}
	if (!base) return null;
	const withoutJs = base.replace(/\.js$/, "");
	for (const candidate of [`${withoutJs}.ts`, join(withoutJs, "index.ts")]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

function parseSpecifiers(list: string): NamedSpecifier[] {
	return list
		.split(",")
		.map((raw) => raw.trim())
		.filter((raw) => raw && !raw.startsWith("type "))
		.map((raw) => {
			const [imported, exported] = raw.split(/\s+as\s+/).map((part) => part.trim());
			return { imported, exported: exported ?? imported };
		});
}

const cache = new Map<string, ModuleInfo>();

export function parseModule(file: string): ModuleInfo {
	const cached = cache.get(file);
	if (cached) return cached;

	const source = stripComments(readFileSync(file, "utf8"));
	const imports: ImportRecord[] = [];
	const reExports: ReExport[] = [];
	const localExports = new Set<string>();
	const add = (spec: string, names: NamedSpecifier[] | null) => {
		const target = resolveSpecifier(file, spec);
		if (target) imports.push({ target, names });
	};

	for (const m of source.matchAll(
		/import\s+(type\s+)?(?:([\w$]+)\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g
	)) {
		if (m[1]) continue;
		add(m[4], parseSpecifiers(m[3]));
		if (m[2]) add(m[4], null);
	}
	for (const m of source.matchAll(/import\s+(type\s+)?\*\s+as\s+[\w$]+\s+from\s*["']([^"']+)["']/g)) {
		if (!m[1]) add(m[2], null);
	}
	for (const m of source.matchAll(/import\s+(type\s+)?([\w$]+)\s+from\s*["']([^"']+)["']/g)) {
		if (!m[1] && m[2] !== "type") add(m[3], null);
	}
	for (const m of source.matchAll(/import\s*["']([^"']+)["']/g)) add(m[1], null);
	for (const m of source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) add(m[1], null);

	for (const m of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
		if (m[1]) continue;
		const target = resolveSpecifier(file, m[3]);
		if (target) reExports.push({ target, names: parseSpecifiers(m[2]) });
	}
	for (const m of source.matchAll(/export\s+\*\s+(?:as\s+[\w$]+\s+)?from\s*["']([^"']+)["']/g)) {
		const target = resolveSpecifier(file, m[1]);
		if (target) reExports.push({ target, names: null });
	}
	for (const m of source.matchAll(
		/export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([\w$]+)/g
	)) {
		localExports.add(m[1]);
	}
	for (const m of source.matchAll(/export\s*\{([^}]*)\}(?!\s*from)/g)) {
		for (const { exported } of parseSpecifiers(m[1])) localExports.add(exported);
	}

	const info = { file, imports, reExports, localExports };
	cache.set(file, info);
	return info;
}

/** The concrete module (and its local name) that defines `name` as exported by `file`. */
export function resolveExport(file: string, name: string, seen = new Set<string>()): Resolved | null {
	const key = `${file}#${name}`;
	if (seen.has(key)) return null;
	seen.add(key);

	const info = parseModule(file);
	if (info.localExports.has(name)) return { file, name };
	for (const reExport of info.reExports) {
		if (reExport.names) {
			const match = reExport.names.find((specifier) => specifier.exported === name);
			if (match) return resolveExport(reExport.target, match.imported, seen);
		}
	}
	for (const reExport of info.reExports) {
		if (!reExport.names) {
			const found = resolveExport(reExport.target, name, seen);
			if (found) return found;
		}
	}
	return null;
}

/** A module and every module it re-exports, for imports that cannot be resolved by name. */
function reExportClosure(file: string, into = new Set<string>()): Set<string> {
	if (into.has(file)) return into;
	into.add(file);
	for (const reExport of parseModule(file).reExports) reExportClosure(reExport.target, into);
	return into;
}

export interface Edge {
	to: string;
	/** The imported name when the edge came from a named import. */
	name: string | null;
}

/** Outgoing runtime edges of one module, with named imports resolved to concrete modules. */
export function edgesOf(file: string): Edge[] {
	const info = parseModule(file);
	const edges: Edge[] = [];
	for (const record of info.imports) {
		if (record.names) {
			for (const { imported } of record.names) {
				const resolved = resolveExport(record.target, imported);
				if (resolved) {
					edges.push({ to: resolved.file, name: resolved.name });
				} else {
					for (const to of reExportClosure(record.target)) edges.push({ to, name: imported });
				}
			}
		} else {
			for (const to of reExportClosure(record.target)) edges.push({ to, name: null });
		}
	}
	for (const reExport of info.reExports) edges.push({ to: reExport.target, name: null });
	return edges;
}

export function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(full);
		return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
	});
}

export const rel = (file: string) => relative(SRC, file);
