import { IOAuthProvider } from "../interfaces/IOAuthProvider.js";
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";

/**
 * OAuth Authentication Provider implementation
 * Uses OAuth 2.0 for authentication with ServiceNow
 */
export class OAuthProvider implements IOAuthProvider {
	private baseUrl: string;
	private clientId: string;
	private clientSecret: string;
	private accessToken: string;
	private refreshToken: string;
	private username: string;
	private password: string;
	private tokenExpiry: Date | null = null;

	/**
	 * Create a new OAuthProvider
	 * @param baseUrl - The base URL of the ServiceNow instance
	 * @param clientId - The OAuth client ID
	 * @param clientSecret - The OAuth client secret
	 * @param accessToken - Optional initial access token
	 * @param refreshToken - Optional initial refresh token
	 * @param username - Optional username for password grant
	 * @param password - Optional password for password grant
	 */
	constructor(
		baseUrl: string,
		clientId: string,
		clientSecret: string,
		accessToken?: string,
		refreshToken?: string,
		username?: string,
		password?: string
	) {
		this.baseUrl = baseUrl;
		this.clientId = clientId;
		this.clientSecret = clientSecret;
		this.accessToken = accessToken || "";
		this.refreshToken = refreshToken || "";
		this.username = username || "";
		this.password = password || "";
	}

	/**
	 * Get authentication headers for API requests
	 * @returns Authorization header with OAuth access token
	 */
	async getAuthHeaders(): Promise<Record<string, string>> {
		// If access token is expired or not set, refresh it
		if (!this.accessToken || this.isAccessTokenExpired()) {
			await this.refreshAccessToken();
		}

		return {
			Authorization: `Bearer ${this.accessToken}`
		};
	}

	/**
	 * Check if the current authentication is valid
	 * @returns True if access token exists and is not expired
	 */
	async isValid(): Promise<boolean> {
		return Boolean(this.accessToken) && !this.isAccessTokenExpired();
	}

	/**
	 * Get the type of authentication provider
	 * @returns 'oauth'
	 */
	getType(): string {
		return "oauth";
	}

	/**
	 * Get the current access token
	 * @returns The access token
	 */
	getAccessToken(): string {
		return this.accessToken;
	}

	/**
	 * Get the refresh token
	 * @returns The refresh token
	 */
	getRefreshToken(): string {
		return this.refreshToken;
	}

	/**
	 * Check if the access token is expired
	 * @returns True if the token is expired, false otherwise
	 */
	isAccessTokenExpired(): boolean {
		if (!this.tokenExpiry) {
			return true;
		}

		// Consider token expired 5 minutes before actual expiry
		const now = new Date();
		const expiryWithBuffer = new Date(this.tokenExpiry.getTime() - 5 * 60 * 1000);
		return now >= expiryWithBuffer;
	}

	/**
	 * Get the client ID used for OAuth
	 * @returns The client ID
	 */
	getClientId(): string {
		return this.clientId;
	}

	/**
	 * Get the client secret used for OAuth
	 * @returns The client secret
	 */
	getClientSecret(): string {
		return this.clientSecret;
	}

	/**
	 * Obtain access and refresh tokens using password grant
	 * @param username - The username for authentication
	 * @param password - The password for authentication
	 * @returns A new valid access token
	 */
	async obtainTokensWithPasswordGrant(username: string, password: string): Promise<string> {
		try {
			const url = new URL("/oauth_token.do", this.baseUrl);

			// ServiceNow OAuth token endpoint expects form data
			const formData = new URLSearchParams();
			formData.append("grant_type", "password");
			formData.append("username", username);
			formData.append("password", password);
			formData.append("client_id", this.clientId);
			formData.append("client_secret", this.clientSecret);

			logger.info("Obtaining tokens with password grant");

			const response = await request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json"
				},
				body: formData.toString()
			});

			if (response.statusCode >= 400) {
				throw new Error(
					`ServiceNow OAuth token acquisition failed: ${response.statusCode}`
				);
			}

			const data = (await response.body.json()) as any;
			this.accessToken = data.access_token;

			// Store refresh token if provided
			if (data.refresh_token) {
				this.refreshToken = data.refresh_token;
			}

			// Set token expiry if provided
			if (data.expires_in) {
				this.tokenExpiry = new Date(Date.now() + data.expires_in * 1000);
			}

			return this.accessToken;
		} catch (error) {
			logger.error("OAuth token acquisition failed", { error: getErrorMessage(error) });
			throw error;
		}
	}

	/**
	 * Obtain tokens using client credentials grant
	 * @returns A new valid access token
	 */
	async obtainTokensWithClientCredentials(): Promise<string> {
		try {
			const url = new URL("/oauth_token.do", this.baseUrl);

			// ServiceNow OAuth token endpoint expects form data
			const formData = new URLSearchParams();
			formData.append("grant_type", "client_credentials");
			formData.append("client_id", this.clientId);
			formData.append("client_secret", this.clientSecret);

			logger.info("Obtaining tokens with client credentials grant");

			const response = await request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json"
				},
				body: formData.toString()
			});

			if (response.statusCode >= 400) {
				throw new Error(
					`ServiceNow OAuth client credentials grant failed: ${response.statusCode}`
				);
			}

			const data = (await response.body.json()) as any;
			this.accessToken = data.access_token;

			// Store refresh token if provided
			if (data.refresh_token) {
				this.refreshToken = data.refresh_token;
			}

			// Set token expiry if provided
			if (data.expires_in) {
				this.tokenExpiry = new Date(Date.now() + data.expires_in * 1000);
			}

			return this.accessToken;
		} catch (error) {
			logger.error("OAuth client credentials grant failed", {
				error: getErrorMessage(error)
			});
			throw error;
		}
	}

	/**
	 * Refresh the access token using the refresh token
	 * @returns A new valid access token
	 */
	async refreshAccessToken(): Promise<string> {
		try {
			// If no refresh token is available, try to get initial tokens with username/password
			if (!this.refreshToken) {
				if (this.username && this.password) {
					logger.info("No refresh token available, attempting to obtain tokens");
					return this.obtainTokensWithPasswordGrant(this.username, this.password);
				} else {
					// If no username/password, try client credentials
					logger.info(
						"No refresh token or username/password available, attempting client credentials grant"
					);
					return this.obtainTokensWithClientCredentials();
				}
			}

			const url = new URL("/oauth_token.do", this.baseUrl);

			// ServiceNow OAuth token endpoint expects form data
			const formData = new URLSearchParams();
			formData.append("grant_type", "refresh_token");
			formData.append("refresh_token", this.refreshToken);
			formData.append("client_id", this.clientId);
			formData.append("client_secret", this.clientSecret);

			const response = await request(url.toString(), {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json"
				},
				body: formData.toString()
			});

			if (response.statusCode >= 400) {
				// If refresh token is invalid and we have username/password, try to get new tokens
				if (this.username && this.password) {
					logger.info("Refresh token invalid, attempting to obtain new tokens");
					return this.obtainTokensWithPasswordGrant(this.username, this.password);
				}
				throw new Error(`ServiceNow OAuth token refresh failed: ${response.statusCode}`);
			}

			const data = (await response.body.json()) as any;
			this.accessToken = data.access_token;

			// Update refresh token if provided
			if (data.refresh_token) {
				this.refreshToken = data.refresh_token;
			}

			// Set token expiry if provided
			if (data.expires_in) {
				this.tokenExpiry = new Date(Date.now() + data.expires_in * 1000);
			}

			return this.accessToken;
		} catch (error) {
			logger.error("OAuth token refresh failed", { error: getErrorMessage(error) });
			throw error;
		}
	}
}
