/**
 * AuthService test utilities
 */
import { vi } from "vitest";
import { AuthService, AuthType, AuthConfig } from "../../src/auth/index.js";
import { IAuthProvider } from "../../src/auth/interfaces/IAuthProvider.js";

/**
 * Create a mock auth provider for testing
 */
export function createMockAuthProvider(overrides: Partial<IAuthProvider> = {}): IAuthProvider {
	return {
		getAuthHeaders: vi.fn().mockResolvedValue({
			Authorization: "Basic dGVzdF91c2VyOnRlc3RfcGFzc3dvcmQ="
		}),
		isValid: vi.fn().mockResolvedValue(true),
		getType: vi.fn().mockReturnValue("basic"),
		...overrides
	};
}

/**
 * Default test auth configuration
 */
export const testAuthConfig: AuthConfig = {
	type: AuthType.BASIC,
	baseUrl: "https://test.service-now.com",
	username: "test_user",
	password: "test_password"
};

/**
 * Setup AuthService for testing with a specific config
 */
export function setupTestAuthService(config?: AuthConfig): AuthService {
	AuthService.resetInstance();
	return AuthService.getInstance(config || testAuthConfig);
}

/**
 * Reset AuthService singleton after tests
 */
export function resetAuthService(): void {
	AuthService.resetInstance();
}

/**
 * Create a mock logger for testing
 */
export function createMockLogger() {
	return {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		trace: vi.fn(),
		child: vi.fn().mockReturnThis(),
		level: "error"
	};
}
