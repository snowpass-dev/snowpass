import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Run from the repo root: npx vitest run --root extension
const src = (dir) => fileURLToPath(new URL(`../src/${dir}`, import.meta.url));

export default defineConfig({
	// Keep vite's cache out of the extension folder, which ships as-is.
	cacheDir: fileURLToPath(new URL("../node_modules/.vite/extension", import.meta.url)),
	test: {
		environment: "node",
		include: ["test/**/*.test.js"],
		globals: false
	},
	// Same aliases as the root config, so the constants test can import the
	// server's TypeScript constants.
	resolve: {
		alias: Object.fromEntries(
			["auth", "config", "prompts", "resources", "server", "services", "tools", "utils"].map(
				(dir) => [`@${dir}`, src(dir)]
			)
		)
	}
});
