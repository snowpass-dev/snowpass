import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
	test: {
		environment: "node",
		include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
		exclude: ["node_modules", "dist"],
		// companionEnv first: it isolates the companion home/keychain/auto-spawn
		// before any test module is imported.
		setupFiles: ["./tests/helpers/companionEnv.ts", "./tests/setup.ts"],
		globals: true,
		coverage: {
			provider: "v8",
			reporter: ["text", "json", "html"],
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts", "src/index.ts", "node_modules", "dist"],
			thresholds: {
				branches: 30,
				functions: 35,
				lines: 35,
				statements: 35
			}
		},
		// Ensure tests run sequentially to avoid AuthService singleton issues
		fileParallelism: false
	},
	resolve: {
		alias: {
			"@auth": resolve(__dirname, "./src/auth"),
			"@config": resolve(__dirname, "./src/config"),
			"@prompts": resolve(__dirname, "./src/prompts"),
			"@resources": resolve(__dirname, "./src/resources"),
			"@server": resolve(__dirname, "./src/server"),
			"@services": resolve(__dirname, "./src/services"),
			"@tools": resolve(__dirname, "./src/tools"),
			"@utils": resolve(__dirname, "./src/utils")
		}
	}
});
