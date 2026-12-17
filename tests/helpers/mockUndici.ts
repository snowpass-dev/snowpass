/**
 * Undici mock utilities for testing
 */
import { vi } from "vitest";

export interface MockResponseOptions {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}

/**
 * Create a mock response for undici request
 */
export function createMockResponse(options: MockResponseOptions = {}) {
	const { statusCode = 200, body = { result: [] }, headers = {} } = options;

	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

/**
 * Sample mock data
 */
export const mockIncidentData = [
	{
		sys_id: "1234567890abcdef",
		number: "INC0010001",
		short_description: "Test incident 1",
		state: "1",
		priority: "3"
	},
	{
		sys_id: "abcdef1234567890",
		number: "INC0010002",
		short_description: "Test incident 2",
		state: "2",
		priority: "2"
	}
];

export const mockUserData = [
	{
		sys_id: "user123456789abc",
		user_name: "john.doe",
		first_name: "John",
		last_name: "Doe",
		email: "john.doe@example.com"
	}
];

/**
 * Create a mock undici module
 */
export function createMockUndici(responseOptions: MockResponseOptions = {}) {
	return {
		request: vi.fn().mockResolvedValue(createMockResponse(responseOptions))
	};
}
