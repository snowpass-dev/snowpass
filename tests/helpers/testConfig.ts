/**
 * Test configuration and environment setup utilities
 */

/**
 * Default test environment variables
 */
export const TEST_ENV = {
	SNC_BASE_URL: "https://test.service-now.com",
	SNC_AUTH_TYPE: "basic",
	SNC_USER: "test_user",
	SNC_PASS: "test_password",
	SNC_CLIENT_ID: "test_client_id",
	SNC_CLIENT_SECRET: "test_client_secret",
	SNC_ACCESS_TOKEN: "test_access_token",
	SNC_REFRESH_TOKEN: "test_refresh_token",
	SNC_COMPANION_PORT: "9999",
	LOG_LEVEL: "error" // Minimize logging during tests
};

/**
 * Setup test environment variables
 */
export function setupTestEnv(overrides: Partial<typeof TEST_ENV> = {}): void {
	const env = { ...TEST_ENV, ...overrides };
	Object.entries(env).forEach(([key, value]) => {
		process.env[key] = value;
	});
}

/**
 * Clear test environment variables
 */
export function clearTestEnv(): void {
	Object.keys(TEST_ENV).forEach((key) => {
		delete process.env[key];
	});
}

/**
 * Get a mock SNC_CONFIG object for testing
 */
export function getMockSncConfig(overrides: Partial<typeof TEST_ENV> = {}) {
	const env = { ...TEST_ENV, ...overrides };
	return {
		baseUrl: env.SNC_BASE_URL,
		username: env.SNC_USER,
		password: env.SNC_PASS,
		auth: {
			type: env.SNC_AUTH_TYPE,
			clientId: env.SNC_CLIENT_ID,
			clientSecret: env.SNC_CLIENT_SECRET,
			accessToken: env.SNC_ACCESS_TOKEN,
			refreshToken: env.SNC_REFRESH_TOKEN,
			companionPort: env.SNC_COMPANION_PORT
		}
	};
}
