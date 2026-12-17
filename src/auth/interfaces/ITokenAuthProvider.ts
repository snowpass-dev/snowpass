import { IAuthProvider } from "./IAuthProvider.js";

/**
 * Interface for Token Authentication provider
 * Extends the base IAuthProvider with token auth specific methods
 */
export interface ITokenAuthProvider extends IAuthProvider {
	/**
	 * Get the current access token
	 * @returns The access token
	 */
	getToken(): string;

	/**
	 * Check if the token is expired
	 * @returns True if the token is expired, false otherwise
	 */
	isTokenExpired(): boolean;

	/**
	 * Refresh the token if it's expired
	 * @returns A new valid token
	 */
	refreshToken(): Promise<string>;
}
