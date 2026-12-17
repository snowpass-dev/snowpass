import { IAuthProvider } from "./IAuthProvider.js";

/**
 * Interface for Basic Authentication provider
 * Extends the base IAuthProvider with basic auth specific methods
 */
export interface IBasicAuthProvider extends IAuthProvider {
	/**
	 * Get the username used for basic authentication
	 * @returns The username
	 */
	getUsername(): string;

	/**
	 * Get the password used for basic authentication
	 * @returns The password
	 */
	getPassword(): string;
}
