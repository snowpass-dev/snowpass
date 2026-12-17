#!/usr/bin/env node
/**
 * Offline shape checks for the distribution manifests, run in CI where the `claude` and
 * `mcpb` CLIs are not installed. They mirror the rules those tools enforce that are easy to
 * break by hand; `claude plugin validate .` and `npx @anthropic-ai/mcpb validate` remain the
 * authoritative checks.
 *
 *   node scripts/validate-manifests.mjs
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const errors = [];
const fail = (file, message) => errors.push(`${file}: ${message}`);

function readJson(file) {
	try {
		return JSON.parse(readFileSync(join(root, file), "utf8"));
	} catch (error) {
		fail(file, `cannot read or parse (${error.message})`);
		return undefined;
	}
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isString = (value) => typeof value === "string" && value.length > 0;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const USER_CONFIG_REF = /\$\{user_config\.([A-Za-z0-9_]+)\}/g;

function checkKeys(file, where, obj, allowed) {
	for (const key of Object.keys(obj)) {
		if (!allowed.includes(key)) fail(file, `${where}: unknown key "${key}"`);
	}
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * A manifest's icon must exist inside the repository (release builds copy it, and a missing
 * file only fails at release time) and, when it is a .png, actually be a PNG.
 */
function checkIcon(file, where, relPath, baseDir = "") {
	if (!isString(relPath)) {
		fail(file, `${where} must be a relative path`);
		return;
	}
	const target = normalize(join(baseDir, relPath));
	if (target.startsWith("..") || relPath.startsWith("/")) {
		fail(file, `${where} (${relPath}) must stay inside ${baseDir || "the repository"}`);
		return;
	}
	if (!existsSync(join(root, target))) {
		fail(file, `${where} references ${target}, which does not exist`);
		return;
	}
	if (/\.png$/i.test(target)) {
		const head = readFileSync(join(root, target)).subarray(0, PNG_SIGNATURE.length);
		if (!head.equals(PNG_SIGNATURE)) fail(file, `${where}: ${target} is not a PNG file`);
	}
}

/** Collect every ${user_config.KEY} reference in a JSON value. */
function userConfigRefs(value) {
	return [...JSON.stringify(value).matchAll(USER_CONFIG_REF)].map((match) => match[1]);
}

const pkg = readJson("package.json") ?? {};

// --- Claude Code marketplace -------------------------------------------------------------
const MARKETPLACE = ".claude-plugin/marketplace.json";
const marketplace = readJson(MARKETPLACE);
const pluginDirs = [];
if (marketplace) {
	if (
		!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(marketplace.name ?? "") ||
		marketplace.name.includes("..")
	)
		fail(MARKETPLACE, "name must be letters, digits, '.', '_' or '-'");
	if (!isObject(marketplace.owner) || !isString(marketplace.owner.name))
		fail(MARKETPLACE, "owner.name is required");
	if (!Array.isArray(marketplace.plugins) || marketplace.plugins.length === 0)
		fail(MARKETPLACE, "plugins must be a non-empty array");
	for (const [i, entry] of (marketplace.plugins ?? []).entries()) {
		const where = `plugins[${i}]`;
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name ?? ""))
			fail(MARKETPLACE, `${where}.name is invalid`);
		if (!isString(entry.description)) fail(MARKETPLACE, `${where}.description is required`);
		if ("version" in entry)
			fail(MARKETPLACE, `${where}: keep version in plugin.json only (it takes precedence)`);
		if (typeof entry.source === "string") {
			if (!entry.source.startsWith("./"))
				fail(MARKETPLACE, `${where}.source must be a ./relative path`);
			else if (!existsSync(join(root, entry.source, ".claude-plugin", "plugin.json")))
				fail(MARKETPLACE, `${where}.source has no .claude-plugin/plugin.json`);
			else pluginDirs.push({ dir: entry.source, name: entry.name });
		} else if (!isObject(entry.source)) {
			fail(MARKETPLACE, `${where}.source is required`);
		}
	}
}

// --- Claude Code plugins -----------------------------------------------------------------
const USER_CONFIG_KEYS = [
	"type",
	"title",
	"description",
	"required",
	"default",
	"options",
	"multiple",
	"sensitive",
	"min",
	"max"
];
for (const { dir, name } of pluginDirs) {
	const PLUGIN = join(dir, ".claude-plugin/plugin.json");
	const plugin = readJson(PLUGIN);
	if (!plugin) continue;
	if (!KEBAB.test(plugin.name ?? "")) fail(PLUGIN, "name must be kebab-case");
	if (plugin.name !== name)
		fail(PLUGIN, `name "${plugin.name}" differs from marketplace "${name}"`);
	if (!SEMVER.test(plugin.version ?? "")) fail(PLUGIN, "version must be semver");
	if (!isString(plugin.description)) fail(PLUGIN, "description is required");
	if (!isObject(plugin.author) || !isString(plugin.author.name))
		fail(PLUGIN, "author.name is required");
	if ("icon" in plugin) checkIcon(PLUGIN, "icon", plugin.icon, dir);

	const declared = new Set();
	for (const [key, option] of Object.entries(plugin.userConfig ?? {})) {
		const where = `userConfig.${key}`;
		declared.add(key);
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) fail(PLUGIN, `${where}: invalid key`);
		if (!isObject(option)) {
			fail(PLUGIN, `${where} must be an object`);
			continue;
		}
		checkKeys(PLUGIN, where, option, USER_CONFIG_KEYS);
		if (!["string", "number", "boolean", "directory", "file"].includes(option.type))
			fail(PLUGIN, `${where}.type is invalid`);
		if (!isString(option.title)) fail(PLUGIN, `${where}.title is required`);
		if (!isString(option.description)) fail(PLUGIN, `${where}.description is required`);
		if (option.sensitive && option.type !== "string")
			fail(PLUGIN, `${where}: only string options can be sensitive`);
	}

	const MCP = join(dir, ".mcp.json");
	if (existsSync(join(root, MCP))) {
		const mcp = readJson(MCP);
		if (mcp && !isObject(mcp.mcpServers)) fail(MCP, "mcpServers must be an object");
		for (const [server, config] of Object.entries(mcp?.mcpServers ?? {})) {
			if (!isString(config.command) && !isString(config.url))
				fail(MCP, `mcpServers.${server} needs command or url`);
			for (const ref of userConfigRefs(config)) {
				if (!declared.has(ref))
					fail(MCP, `mcpServers.${server} references undeclared user_config.${ref}`);
			}
			const pinned = (config.args ?? []).find((arg) => String(arg).startsWith(pkg.name));
			if (config.command === "npx" && !pinned)
				fail(MCP, `mcpServers.${server} should run ${pkg.name} through npx`);
		}
	}

	const skillsDir = join(root, dir, "skills");
	for (const skill of existsSync(skillsDir) ? readdirSync(skillsDir) : []) {
		const SKILL = join(dir, "skills", skill, "SKILL.md");
		if (!existsSync(join(root, SKILL))) {
			fail(SKILL, "missing");
			continue;
		}
		const text = readFileSync(join(root, SKILL), "utf8");
		const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
		if (!front) {
			fail(SKILL, "must start with --- YAML frontmatter");
			continue;
		}
		const nameLine = /^name:\s*(.+)$/m.exec(front[1]);
		const descLine = /^description:\s*(.+)$/m.exec(front[1]);
		if (!nameLine || nameLine[1].trim() !== skill)
			fail(SKILL, `frontmatter name must be "${skill}"`);
		if (!descLine || descLine[1].trim().length < 20)
			fail(SKILL, "frontmatter description is required");
		else if (descLine[1].length > 1024)
			fail(SKILL, "description is longer than 1024 characters");
	}
}

// --- MCP Registry server.json ------------------------------------------------------------
const SERVER = "server.json";
const server = readJson(SERVER);
if (server) {
	const schema = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
	if (server.$schema !== schema) fail(SERVER, `$schema must be ${schema}`);
	if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(server.name ?? ""))
		fail(SERVER, "name must be reverse-DNS with one slash");
	// The registry checks the published npm package for this field and rejects the publish
	// without it, after npm publish has already happened.
	if (server.name !== pkg.mcpName)
		fail(SERVER, `name must equal package.json "mcpName" (is ${JSON.stringify(pkg.mcpName)})`);
	if (!isString(server.description) || server.description.length > 100)
		fail(
			SERVER,
			`description must be 1-100 characters (is ${server.description?.length ?? 0})`
		);
	if (server.title !== undefined && (!isString(server.title) || server.title.length > 100))
		fail(SERVER, "title must be 1-100 characters");
	if (!SEMVER.test(server.version ?? "")) fail(SERVER, "version must be semver");
	if (
		!isObject(server.repository) ||
		!isString(server.repository.url) ||
		!isString(server.repository.source)
	)
		fail(SERVER, "repository.url and repository.source are required");
	for (const [i, entry] of (server.packages ?? []).entries()) {
		const where = `packages[${i}]`;
		if (!isString(entry.registryType) || !isString(entry.identifier))
			fail(SERVER, `${where}: registryType and identifier are required`);
		if (!isObject(entry.transport) || !isString(entry.transport.type))
			fail(SERVER, `${where}.transport.type is required`);
		if (entry.registryType === "npm" && entry.identifier !== pkg.name)
			fail(SERVER, `${where}.identifier must be ${pkg.name}`);
		for (const env of entry.environmentVariables ?? []) {
			if (!isString(env.name)) fail(SERVER, `${where}: environment variable without a name`);
			if (env.format && !["string", "number", "boolean", "filepath"].includes(env.format))
				fail(SERVER, `${where}: ${env.name} has invalid format`);
			if (env.choices && env.default && !env.choices.includes(env.default))
				fail(SERVER, `${where}: ${env.name} default is not one of its choices`);
		}
	}
}

// --- Claude Desktop bundle manifest ------------------------------------------------------
const MCPB = "mcpb/manifest.json";
const mcpb = readJson(MCPB);
if (mcpb) {
	checkKeys(MCPB, "manifest", mcpb, [
		"$schema",
		"manifest_version",
		"name",
		"display_name",
		"version",
		"description",
		"long_description",
		"author",
		"repository",
		"homepage",
		"documentation",
		"support",
		"icon",
		"icons",
		"screenshots",
		"localization",
		"server",
		"tools",
		"tools_generated",
		"prompts",
		"prompts_generated",
		"keywords",
		"license",
		"privacy_policies",
		"compatibility",
		"user_config",
		"_meta"
	]);
	if (mcpb.manifest_version !== "0.3") fail(MCPB, 'manifest_version must be "0.3"');
	for (const key of ["name", "version", "description"]) {
		if (!isString(mcpb[key])) fail(MCPB, `${key} is required`);
	}
	if (!isObject(mcpb.author) || !isString(mcpb.author.name))
		fail(MCPB, "author.name is required");
	// The bundle is staged by scripts/build-mcpb.mjs, which copies MCPB_ICON_SOURCE to the
	// manifest's icon path. Check the source exists and that the build still copies it.
	if ("icon" in mcpb) {
		const MCPB_ICON_SOURCE = "asset/icons/icon-512.png";
		checkIcon(MCPB, "icon (source for build-mcpb.mjs)", MCPB_ICON_SOURCE);
		const build = readFileSync(join(root, "scripts/build-mcpb.mjs"), "utf8");
		const segments = MCPB_ICON_SOURCE.split("/")
			.map((part) => `"${part}"`)
			.join(", ");
		if (!build.includes(segments))
			fail(
				MCPB,
				`scripts/build-mcpb.mjs no longer copies ${MCPB_ICON_SOURCE}; update this check`
			);
		if (!isString(mcpb.icon) || mcpb.icon.includes("/") || !/\.png$/i.test(mcpb.icon))
			fail(MCPB, "icon must be a .png file name at the bundle root");
	}
	const srv = mcpb.server ?? {};
	if (!["node", "python", "binary"].includes(srv.type)) fail(MCPB, "server.type is invalid");
	if (!isString(srv.entry_point)) fail(MCPB, "server.entry_point is required");
	if (!isString(srv.mcp_config?.command)) fail(MCPB, "server.mcp_config.command is required");
	const declared = new Set();
	for (const [key, option] of Object.entries(mcpb.user_config ?? {})) {
		declared.add(key);
		checkKeys(MCPB, `user_config.${key}`, option, [
			"type",
			"title",
			"description",
			"required",
			"default",
			"multiple",
			"sensitive",
			"min",
			"max"
		]);
		for (const field of ["type", "title", "description"]) {
			if (!isString(option[field])) fail(MCPB, `user_config.${key}.${field} is required`);
		}
	}
	for (const ref of userConfigRefs(srv.mcp_config ?? {})) {
		if (!declared.has(ref))
			fail(MCPB, `server.mcp_config references undeclared user_config.${ref}`);
	}
}

// --- Browser extension -------------------------------------------------------------------
const EXTENSION = "extension/manifest.json";
const extension = readJson(EXTENSION);
if (extension) {
	if (extension.manifest_version !== 3) fail(EXTENSION, "manifest_version must be 3");
	if (!/^\d+(\.\d+){0,3}$/.test(extension.version ?? ""))
		fail(EXTENSION, "version must be 1-4 dot-separated integers");
	if ((extension.description ?? "").length > 132)
		fail(EXTENSION, "description must be at most 132 characters");
	const iconSets = [
		["icons", extension.icons],
		["action.default_icon", extension.action?.default_icon]
	];
	for (const [where, icons] of iconSets) {
		if (icons === undefined) continue;
		if (!isObject(icons)) {
			fail(EXTENSION, `${where} must map sizes to files`);
			continue;
		}
		for (const [size, icon] of Object.entries(icons))
			checkIcon(EXTENSION, `${where}.${size}`, icon, "extension");
	}
}

if (errors.length > 0) {
	for (const error of errors) console.error(`- ${error}`);
	console.error(`${errors.length} manifest problem(s).`);
	process.exit(1);
}
console.log("Manifests look valid.");
