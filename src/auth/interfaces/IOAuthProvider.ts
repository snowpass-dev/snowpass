import { IAuthProvider } from "./IAuthProvider.js";

/**
 * Interface for OAuth Authentication provider
 * Extends the base IAuthProvider with OAuth specific methods
 */
export interface IOAuthProvider extends IAuthProvider {
	/**
	 * Get the current access token
	 * @returns The access token
	 */
	getAccessToken(): string;

	/**
	 * Get the refresh token
	 * @returns The refresh token
	 */
	getRefreshToken(): string;

	/**
	 * Check if the access token is expired
	 * @returns True if the token is expired, false otherwise
	 */
	isAccessTokenExpired(): boolean;

	/**
	 * Refresh the access token using the refresh token
	 * @returns A new valid access token
	 */
	refreshAccessToken(): Promise<string>;

	/**
	 * Obtain access and refresh tokens using password grant
	 * @param username - The username for authentication
	 * @param password - The password for authentication
	 * @returns A new valid access token
	 */
	obtainTokensWithPasswordGrant(username: string, password: string): Promise<string>;

	/**
	 * Get the client ID used for OAuth
	 * @returns The client ID
	 */
	getClientId(): string;

	/**
	 * Get the client secret used for OAuth
	 * @returns The client secret
	 */
	getClientSecret(): string;

	/**
	 * Obtain tokens using client credentials grant
	 * @returns A new valid access token
	 */
	obtainTokensWithClientCredentials(): Promise<string>;
}
