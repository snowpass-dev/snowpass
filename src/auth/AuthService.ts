import { SNOWPASS_CONFIG } from "../config/index.js";
import { AuthType, AuthConfig, getAuthProvider } from "./index.js";
import { IAuthProvider } from "./interfaces/IAuthProvider.js";
import { logger } from "../utils/logger.js";

/**
 * Service for handling authentication with ServiceNow
 */
export class AuthService {
	private static instance: AuthService;
	private authProvider: IAuthProvider;

	/**
	 * Create a new AuthService
	 * @param config - Optional auth configuration (defaults to SNOWPASS_CONFIG)
	 */
	private constructor(config?: AuthConfig) {
		// Use provided config or create one from SNOWPASS_CONFIG
		const authConfig: AuthConfig = config || {
			type: (SNOWPASS_CONFIG.auth.type as AuthType) || AuthType.BASIC,
			baseUrl: SNOWPASS_CONFIG.baseUrl,
			username: SNOWPASS_CONFIG.username,
			password: SNOWPASS_CONFIG.password,
			clientId: SNOWPASS_CONFIG.auth.clientId,
			clientSecret: SNOWPASS_CONFIG.auth.clientSecret,
			accessToken: SNOWPASS_CONFIG.auth.accessToken,
			refreshToken: SNOWPASS_CONFIG.auth.refreshToken
		};

		// Create auth provider based on config
		this.authProvider = getAuthProvider(authConfig);
		logger.debug(`Initialized AuthService with ${authConfig.type} authentication`);
	}

	/**
	 * Get the singleton instance of AuthService
	 * @param config - Optional auth configuration
	 * @returns The AuthService instance
	 */
	public static getInstance(config?: AuthConfig): AuthService {
		if (!AuthService.instance) {
			AuthService.instance = new AuthService(config);
		}
		return AuthService.instance;
	}

	/**
	 * Get authentication headers for API requests
	 * @returns Record of header name to header value
	 */
	public async getAuthHeaders(): Promise<Record<string, string>> {
		return this.authProvider.getAuthHeaders();
	}

	/**
	 * Check if the current authentication is valid
	 * @returns True if authentication is valid, false otherwise
	 */
	public async isValid(): Promise<boolean> {
		return this.authProvider.isValid();
	}

	/**
	 * Get the type of authentication provider
	 * @returns The authentication type as a string
	 */
	public getType(): string {
		return this.authProvider.getType();
	}

	/**
	 * Reset the singleton instance (useful for testing)
	 */
	public static resetInstance(): void {
		AuthService.instance = undefined as any;
	}

	/**
	 * Force re-initialization of the AuthService with new config
	 * @param config - Optional auth configuration
	 */
	public static reinitialize(config?: AuthConfig): AuthService {
		AuthService.resetInstance();
		return AuthService.getInstance(config);
	}
}
