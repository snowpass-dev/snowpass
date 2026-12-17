#!/usr/bin/env node
/**
 * Zip the MCP Connector browser extension for the Chrome Web Store and GitHub releases.
 *
 *   node scripts/pack-extension.mjs   -> dist-artifacts/mcp-connector-<version>.zip
 *
 * The zip holds extension/ minus development files (tests, vitest config, the developer
 * README), with manifest.json at the root. It is written by a small built-in zip writer
 * (node:zlib) so it needs no `zip` binary and works the same on every OS. Entries are
 * sorted and carry a fixed timestamp, so the same sources always give the same bytes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const extensionDir = join(root, "extension");
const outDir = join(root, "dist-artifacts");

/** Paths relative to extension/ (forward slashes) that never ship. */
const EXCLUDED_DIRS = new Set(["test", "node_modules", "coverage"]);
const EXCLUDED_FILES = new Set(["README.md", "vitest.config.mjs", "vitest.config.js"]);
const isExcludedName = (name) =>
	name.startsWith(".") || name === "Thumbs.db" || name.endsWith(".map");

function collect(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (isExcludedName(entry.name)) continue;
		const full = join(dir, entry.name);
		const rel = relative(extensionDir, full).split(sep).join("/");
		if (entry.isDirectory()) {
			if (EXCLUDED_DIRS.has(rel)) continue;
			files.push(...collect(full));
		} else if (entry.isFile()) {
			if (EXCLUDED_FILES.has(rel)) continue;
			files.push(rel);
		}
	}
	return files;
}

const manifest = JSON.parse(readFileSync(join(extensionDir, "manifest.json"), "utf8"));
const files = collect(extensionDir).sort();

// Every file the manifest points at must be in the archive.
const referenced = [
	manifest.background?.service_worker,
	manifest.action?.default_popup,
	...Object.values(manifest.icons ?? {}),
	...Object.values(manifest.action?.default_icon ?? {})
].filter(Boolean);
const missing = referenced.filter((path) => !files.includes(path));
if (missing.length > 0) {
	console.error(`manifest.json references files that are not packed: ${missing.join(", ")}`);
	process.exit(1);
}

// 1980-01-01 00:00:00, the earliest DOS timestamp: keeps the archive reproducible.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

const locals = [];
const centrals = [];
let offset = 0;
for (const name of files) {
	const data = readFileSync(join(extensionDir, ...name.split("/")));
	const deflated = deflateRawSync(data, { level: 9 });
	const stored = deflated.length >= data.length;
	const body = stored ? data : deflated;
	const method = stored ? 0 : 8;
	const crc = crc32(data);
	const nameBytes = Buffer.from(name, "utf8");
	const mode = statSync(join(extensionDir, ...name.split("/"))).mode & 0o111 ? 0o755 : 0o644;

	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(20, 4); // version needed: 2.0
	local.writeUInt16LE(UTF8_FLAG, 6);
	local.writeUInt16LE(method, 8);
	local.writeUInt16LE(DOS_TIME, 10);
	local.writeUInt16LE(DOS_DATE, 12);
	local.writeUInt32LE(crc, 14);
	local.writeUInt32LE(body.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(nameBytes.length, 26);
	local.writeUInt16LE(0, 28);

	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix, 2.0 (so the mode bits apply)
	central.writeUInt16LE(20, 6);
	central.writeUInt16LE(UTF8_FLAG, 8);
	central.writeUInt16LE(method, 10);
	central.writeUInt16LE(DOS_TIME, 12);
	central.writeUInt16LE(DOS_DATE, 14);
	central.writeUInt32LE(crc, 16);
	central.writeUInt32LE(body.length, 20);
	central.writeUInt32LE(data.length, 24);
	central.writeUInt16LE(nameBytes.length, 28);
	central.writeUInt16LE(0, 30); // extra length
	central.writeUInt16LE(0, 32); // comment length
	central.writeUInt16LE(0, 34); // disk number
	central.writeUInt16LE(0, 36); // internal attributes
	central.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38); // regular file + mode
	central.writeUInt32LE(offset, 42);

	locals.push(local, nameBytes, body);
	centrals.push(central, nameBytes);
	offset += local.length + nameBytes.length + body.length;
}

const centralSize = centrals.reduce((sum, buf) => sum + buf.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `mcp-connector-${manifest.version}.zip`);
writeFileSync(outFile, Buffer.concat([...locals, ...centrals, end]));
console.log(`${relative(root, outFile)} (${files.length} files)`);
for (const name of files) console.log(`  ${name}`);
