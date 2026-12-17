/**
 * Global test setup for Vitest
 */
import { beforeAll, afterAll, afterEach, vi } from "vitest";
import { setupTestEnv, clearTestEnv } from "./helpers/testConfig.js";

// Setup before all tests
beforeAll(() => {
	// Set up test environment variables before importing any modules that use them
	setupTestEnv();
});

// Reset mocks after each test
afterEach(() => {
	vi.clearAllMocks();
});

// Cleanup after all tests
afterAll(() => {
	clearTestEnv();
});

// Mock the logger to prevent output pollution during tests
vi.mock("../src/utils/logger.js", () => ({
	logger: {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		trace: vi.fn(),
		child: vi.fn().mockReturnThis(),
		level: "error"
	}
}));
