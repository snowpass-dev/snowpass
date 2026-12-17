/**
 * Single source of truth for the server version.
 *
 * The version lives in package.json. This module reads it once at load time
 * so the rest of the codebase can import a single constant instead of
 * duplicating the literal.
 */
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(here, "../package.json"), "utf8")) as {
	version: string;
};

export const SERVER_VERSION = pkg.version;
