import { ITokenAuthProvider } from "../interfaces/ITokenAuthProvider.js";
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";

/**
 * Token Authentication Provider implementation
 * Uses a token for authentication with ServiceNow
 */
export class TokenAuthProvider implements ITokenAuthProvider {
	private baseUrl: string;
	private token: string;
	private tokenExpiry: Date | null = null;
	private username: string;
	private password: string;

	/**
	 * Create a new TokenAuthProvider
	 * @param baseUrl - The base URL of the ServiceNow instance
	 * @param username - The username for token generation
	 * @param password - The password for token generation
	 * @param initialToken - Optional initial token
	 */
	constructor(baseUrl: string, username: string, password: string, initialToken?: string) {
		this.baseUrl = baseUrl;
		this.username = username;
		this.password = password;
		this.token = initialToken || "";
	}

	/**
	 * Get authentication headers for API requests
	 * @returns Authorization header with token
	 */
	async getAuthHeaders(): Promise<Record<string, string>> {
		// If token is expired or not set, refresh it
		if (!this.token || this.isTokenExpired()) {
			await this.refreshToken();
		}

		return {
			Authorization: `Bearer ${this.token}`
		};
	}

	/**
	 * Check if the current authentication is valid
	 * @returns True if token exists and is not expired
	 */
	async isValid(): Promise<boolean> {
		return Boolean(this.token) && !this.isTokenExpired();
	}

	/**
	 * Get the type of authentication provider
	 * @returns 'token'
	 */
	getType(): string {
		return "token";
	}

	/**
	 * Get the current token
	 * @returns The token
	 */
	getToken(): string {
		return this.token;
	}

	/**
	 * Check if the token is expired
	 * @returns True if the token is expired, false otherwise
	 */
	isTokenExpired(): boolean {
		if (!this.tokenExpiry) {
			return true;
		}

		// Consider token expired 5 minutes before actual expiry
		const now = new Date();
		const expiryWithBuffer = new Date(this.tokenExpiry.getTime() - 5 * 60 * 1000);
		return now >= expiryWithBuffer;
	}

	/**
	 * Refresh the token
	 * @returns A new valid token
	 */
	async refreshToken(): Promise<string> {
		try {
			const url = new URL("/oauth_token.do", this.baseUrl);

			// ServiceNow token endpoint expects form data
			const formData = new URLSearchParams();
			formData.append("grant_type", "password");
			formData.append("username", this.username);
			formData.append("password", this.password);

			const response = await request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json"
				},
				body: formData.toString()
			});

			if (response.statusCode >= 400) {
				throw new Error(`ServiceNow token refresh failed: ${response.statusCode}`);
			}

			const data = (await response.body.json()) as any;
			this.token = data.access_token;

			// Set token expiry if provided
			if (data.expires_in) {
				this.tokenExpiry = new Date(Date.now() + data.expires_in * 1000);
			}

			return this.token;
		} catch (error) {
			logger.error("Token refresh failed", { error: getErrorMessage(error) });
			throw error;
		}
	}
}
