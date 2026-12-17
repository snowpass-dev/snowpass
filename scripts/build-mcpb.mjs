#!/usr/bin/env node
/**
 * Build the Claude Desktop bundle (.mcpb).
 *
 *   npm run build && node scripts/build-mcpb.mjs [--stage-only]
 *     -> dist-artifacts/servicenow-mcp-<version>.mcpb
 *
 * Stages a clean directory in the OS temp folder with mcpb/manifest.json, the compiled
 * dist/, package.json (src/version.ts reads it next to dist/), the lockfile, LICENSE and an
 * icon, installs production dependencies only (plus the native keychain binding for every
 * desktop platform), then runs `mcpb validate` and `mcpb pack`.
 * --stage-only stops after staging and prints the directory.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Pinned so a new mcpb release can't change the bundle format under a tagged build. */
const MCPB_CLI = "@anthropic-ai/mcpb@2.1.2";
const REGISTRY = "https://registry.npmjs.org";
/** Development-only packages that must never reach the bundle. */
const DEV_ONLY = ["typescript", "vitest", "tsx", "prettier", "msw"];
/** Native binding suffixes for the desktop platforms the bundle supports (see compatibility). */
const NATIVE_TARGETS = [
	"darwin-arm64",
	"darwin-x64",
	"win32-x64-msvc",
	"win32-arm64-msvc",
	"linux-x64-gnu",
	"linux-arm64-gnu"
];

const root = fileURLToPath(new URL("../", import.meta.url));
const stageOnly = process.argv.includes("--stage-only");
const win = process.platform === "win32";

function run(command, args, cwd, env = {}) {
	// npm and npx are .cmd shims on Windows, which Node only spawns through a shell.
	execFileSync(win ? `${command}.cmd` : command, args, {
		cwd,
		stdio: "inherit",
		shell: win,
		env: { ...process.env, ...env }
	});
}

function capture(command, args, cwd) {
	return execFileSync(win ? `${command}.cmd` : command, args, {
		cwd,
		shell: win,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"]
	});
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(root, "mcpb", "manifest.json"), "utf8"));
if (manifest.version !== pkg.version) {
	console.error(
		`mcpb/manifest.json is ${manifest.version} but package.json is ${pkg.version}; run node scripts/sync-version.mjs`
	);
	process.exit(1);
}
if (!existsSync(join(root, "dist", "index.js"))) {
	console.error("dist/index.js not found; run npm run build first");
	process.exit(1);
}

// A plain `tsc` (without the postbuild tsc-alias step) leaves "@utils/..." style imports in
// dist/, which crash at startup. Refuse to bundle such a build.
const ALIAS_IMPORT =
	/(?:from\s+|import\s*\(\s*)["']@(?:auth|config|prompts|resources|server|services|tools|utils|companion|cli)\//;
const unresolved = readdirSync(join(root, "dist"), { recursive: true })
	.filter((file) => String(file).endsWith(".js"))
	.filter((file) => ALIAS_IMPORT.test(readFileSync(join(root, "dist", String(file)), "utf8")));
if (unresolved.length > 0) {
	console.error(
		`dist/ has unresolved path aliases (${unresolved.slice(0, 3).join(", ")}...); run npm run build`
	);
	process.exit(1);
}

const stage = mkdtempSync(join(tmpdir(), "servicenow-mcp-mcpb-"));
writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, "\t") + "\n");
cpSync(join(root, "dist"), join(stage, "dist"), {
	recursive: true,
	filter: (src) => !src.endsWith(".map") && !src.endsWith(".d.ts")
});
for (const file of ["package.json", "package-lock.json", "LICENSE", "README.md"]) {
	if (existsSync(join(root, file))) cpSync(join(root, file), join(stage, file));
}
cpSync(join(root, "asset", "icons", "icon-512.png"), join(stage, manifest.icon));

// The repo's .npmrc sets include=dev, which beats --omit=dev. The stage has no .npmrc, and
// npm_config_include overrides any user-level setting.
run(
	"npm",
	["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--registry", REGISTRY],
	stage,
	{ npm_config_include: "prod", npm_config_omit: "dev", NODE_ENV: "production" }
);
const leaked = DEV_ONLY.filter((name) => existsSync(join(stage, "node_modules", name)));
if (leaked.length > 0) {
	console.error(`Development dependencies were installed into the bundle: ${leaked.join(", ")}`);
	process.exit(1);
}

// npm installs a native optional dependency (the OS keychain binding, @napi-rs/keyring-*)
// only for the machine running the build. The bundle runs on every desktop platform, so add
// the binding packages for the others, each checked against the lockfile's integrity hash.
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const nativeBindings = Object.entries(lock.packages ?? {}).filter(([path, meta]) => {
	if (meta.dev || meta.devOptional || !meta.optional || !meta.os) return false;
	const target = NATIVE_TARGETS.find((suffix) => path.endsWith(`-${suffix}`));
	// Only bindings of a package that is actually in the bundle, e.g. @napi-rs/keyring.
	return Boolean(target) && existsSync(join(stage, path.slice(0, -(target.length + 1))));
});
const downloads = mkdtempSync(join(tmpdir(), "servicenow-mcp-mcpb-native-"));
for (const [path, meta] of nativeBindings) {
	const name = path.slice("node_modules/".length);
	const dest = join(stage, path);
	if (existsSync(dest)) continue;
	const [{ filename }] = JSON.parse(
		capture(
			"npm",
			[
				"pack",
				`${name}@${meta.version}`,
				"--json",
				"--pack-destination",
				downloads,
				"--registry",
				REGISTRY
			],
			stage
		)
	);
	const tarball = join(downloads, filename);
	const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
	if (integrity !== meta.integrity) {
		console.error(`${name}@${meta.version}: integrity does not match package-lock.json`);
		process.exit(1);
	}
	mkdirSync(dest, { recursive: true });
	// tar ships with macOS, Linux and Windows 10+. Registry tarballs keep files under package/.
	execFileSync("tar", ["-xzf", tarball, "-C", dest, "--strip-components=1"], {
		stdio: "inherit"
	});
	console.log(`Added ${name}@${meta.version}`);
}

// Dependency test suites are dead weight in the bundle (pino alone ships hundreds of files).
// mcpb pack reads .mcpbignore (gitignore syntax) on top of its defaults (*.map, *.d.ts, ...).
writeFileSync(
	join(stage, ".mcpbignore"),
	["node_modules/**/test/", "node_modules/**/tests/", "node_modules/**/__tests__/", ""].join("\n")
);

if (stageOnly) {
	console.log(`Staged bundle at ${stage}`);
	process.exit(0);
}

const outDir = join(root, "dist-artifacts");
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `servicenow-mcp-${pkg.version}.mcpb`);
run(
	"npx",
	["--yes", "--registry", REGISTRY, MCPB_CLI, "validate", join(stage, "manifest.json")],
	stage
);
run("npx", ["--yes", "--registry", REGISTRY, MCPB_CLI, "pack", stage, outFile], stage);
console.log(`${relative(root, outFile)} (staged in ${stage})`);
