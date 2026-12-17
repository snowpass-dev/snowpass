#!/usr/bin/env node
/**
 * Keep the release version identical in every manifest that carries one.
 *
 *   node scripts/sync-version.mjs            copy package.json's version everywhere
 *   node scripts/sync-version.mjs 1.2.3      set 1.2.3 everywhere (package.json included)
 *   node scripts/sync-version.mjs --check    exit 1 if any file differs from package.json
 *
 * Only the version strings change: each file is edited as text, so its formatting
 * (tabs, one-line arrays) stays exactly as Prettier left it. Every edit is checked by
 * re-parsing the file and comparing it with the expected object.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const root = new URL("../", import.meta.url);

/**
 * Each target lists the JSON paths that hold the version, in document order. The paths are
 * the first N `"version": "..."` pairs in the file; the re-parse check guards that assumption.
 */
const TARGETS = [
	{ file: "package.json", paths: [["version"]] },
	{
		file: "package-lock.json",
		paths: [["version"], ["packages", "", "version"]],
		optional: true
	},
	{
		file: "server.json",
		paths: (json) => [["version"], ...json.packages.map((_, i) => ["packages", i, "version"])]
	},
	{ file: "plugin/.claude-plugin/plugin.json", paths: [["version"]] },
	// Chrome accepts only 1-4 dot-separated integers, so the extension drops any pre-release
	// or build suffix (1.2.0-beta.1 -> 1.2.0).
	{
		file: "extension/manifest.json",
		paths: [["version"]],
		value: (v) => v.replace(/[-+].*$/, "")
	},
	{ file: "mcpb/manifest.json", paths: [["version"]] }
];

const SEMVER =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const VERSION_PAIR = /("version"\s*:\s*)"[^"\\]*"/g;

function get(obj, path) {
	return path.reduce((value, key) => (value == null ? undefined : value[key]), obj);
}

function set(obj, path, value) {
	const parent = get(obj, path.slice(0, -1));
	parent[path[path.length - 1]] = value;
}

function load(target) {
	const url = new URL(target.file, root);
	let text;
	try {
		text = readFileSync(url, "utf8");
	} catch (error) {
		if (target.optional && error.code === "ENOENT") return null;
		throw new Error(`${target.file}: cannot read (${error.message})`);
	}
	const json = JSON.parse(text);
	const paths = typeof target.paths === "function" ? target.paths(json) : target.paths;
	return { url, text, json, paths };
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const positional = args.filter((arg) => !arg.startsWith("--"));
const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--check");
if (unknown.length > 0 || positional.length > 1 || (check && positional.length > 0)) {
	console.error("Usage: node scripts/sync-version.mjs [--check] [newVersion]");
	process.exit(2);
}

const pkg = load(TARGETS[0]);
const version = positional[0] ?? pkg.json.version;
if (!SEMVER.test(version)) {
	console.error(`Not a semantic version: ${version}`);
	process.exit(2);
}

let drift = 0;
let changed = 0;
for (const target of TARGETS) {
	const loaded = load(target);
	if (!loaded) continue;
	const { url, text, json, paths } = loaded;

	const wanted = target.value ? target.value(version) : version;
	const current = paths.map((path) => get(json, path));
	const stale = paths.filter((_, i) => current[i] !== wanted);
	if (stale.length === 0) continue;

	if (check) {
		for (const path of stale) {
			console.error(
				`${target.file}: ${path.map((key) => (key === "" ? '""' : key)).join(".")} is ${JSON.stringify(get(json, path))}, expected ${wanted}`
			);
		}
		drift += stale.length;
		continue;
	}

	let seen = 0;
	const next = text.replace(VERSION_PAIR, (match, prefix) =>
		seen++ < paths.length ? `${prefix}${JSON.stringify(wanted)}` : match
	);
	const expected = structuredClone(json);
	for (const path of paths) set(expected, path, wanted);
	if (!isDeepStrictEqual(JSON.parse(next), expected)) {
		throw new Error(
			`${target.file}: the version fields are not the first "version" keys in the file; update it by hand`
		);
	}
	writeFileSync(url, next);
	changed++;
	console.log(`${target.file}: ${[...new Set(current)].join(", ")} -> ${wanted}`);
}

if (check) {
	if (drift > 0) {
		console.error(
			`Version drift: run "node scripts/sync-version.mjs" to copy ${version} everywhere.`
		);
		process.exit(1);
	}
	console.log(`All manifests are at ${version}.`);
} else if (changed === 0) {
	console.log(`All manifests already at ${version}.`);
}
