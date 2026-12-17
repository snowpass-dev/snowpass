#!/usr/bin/env node
/**
 * Snowpass - Main Entry Point
 *
 * This server provides MCP tools for interacting with ServiceNow instances.
 */

import { validateConfig } from "./config/index.js";
import { logger } from "./utils/index.js";
import { startServer, registerShutdownHandlers } from "./server/index.js";

// Main function to start the MCP server
async function main() {
	try {
		console.error("Starting Snowpass...");

		// Validate configuration
		console.error("Validating configuration...");
		validateConfig();

		// Register shutdown handlers
		console.error("Registering shutdown handlers...");
		registerShutdownHandlers();

		// Start the server
		console.error("Starting server...");
		await startServer();

		// Log startup message
		console.error("Snowpass initialized");
		logger.info("Snowpass initialized");
	} catch (error) {
		console.error("CRITICAL ERROR DURING STARTUP:");
		console.error(error);
		if (error instanceof Error) {
			console.error("Error stack:", error.stack);
		}
		logger.error("Server failed to start", {
			error:
				error instanceof Error
					? { message: error.message, stack: error.stack }
					: String(error)
		});
		process.exit(1);
	}
}

// Start the server
main().catch((error) => {
	logger.error("Server failed to start", { error });
	process.exit(1);
});
