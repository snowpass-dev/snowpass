/**
 * Test configuration and environment setup utilities
 */

/**
 * Default test environment variables
 */
export const TEST_ENV = {
	SNOWPASS_BASE_URL: "https://test.service-now.com",
	SNOWPASS_AUTH_TYPE: "basic",
	SNOWPASS_USER: "test_user",
	SNOWPASS_PASS: "test_password",
	SNOWPASS_CLIENT_ID: "test_client_id",
	SNOWPASS_CLIENT_SECRET: "test_client_secret",
	SNOWPASS_ACCESS_TOKEN: "test_access_token",
	SNOWPASS_REFRESH_TOKEN: "test_refresh_token",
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
 * Get a mock SNOWPASS_CONFIG object for testing
 */
export function getMockSncConfig(overrides: Partial<typeof TEST_ENV> = {}) {
	const env = { ...TEST_ENV, ...overrides };
	return {
		baseUrl: env.SNOWPASS_BASE_URL,
		username: env.SNOWPASS_USER,
		password: env.SNOWPASS_PASS,
		auth: {
			type: env.SNOWPASS_AUTH_TYPE,
			clientId: env.SNOWPASS_CLIENT_ID,
			clientSecret: env.SNOWPASS_CLIENT_SECRET,
			accessToken: env.SNOWPASS_ACCESS_TOKEN,
			refreshToken: env.SNOWPASS_REFRESH_TOKEN
		}
	};
}
