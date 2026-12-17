/**
 * MSW request handlers for ServiceNow API mocking
 */
import { http, HttpResponse } from "msw";
import { TEST_ENV } from "./testConfig.js";

const baseUrl = TEST_ENV.SNOWPASS_BASE_URL;

/**
 * Sample table data for testing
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
 * Default handlers for ServiceNow Table API
 */
export const handlers = [
	// GET table records
	http.get(`${baseUrl}/api/now/table/:table`, ({ params, request }) => {
		const { table } = params;
		const url = new URL(request.url);
		const limit = url.searchParams.get("sysparm_limit") || "10";

		let data = [];
		switch (table) {
			case "incident":
				data = mockIncidentData;
				break;
			case "sys_user":
				data = mockUserData;
				break;
			default:
				data = [{ sys_id: "default123", name: "Default record" }];
		}

		// Apply limit
		const limitNum = parseInt(limit, 10);
		data = data.slice(0, limitNum);

		return HttpResponse.json(
			{ result: data },
			{
				headers: {
					"x-total-count": data.length.toString()
				}
			}
		);
	}),

	// GET single table record by sys_id
	http.get(`${baseUrl}/api/now/table/:table/:sysId`, ({ params }) => {
		const { table, sysId } = params;

		let record = null;
		switch (table) {
			case "incident":
				record = mockIncidentData.find((r) => r.sys_id === sysId) || mockIncidentData[0];
				break;
			case "sys_user":
				record = mockUserData.find((r) => r.sys_id === sysId) || mockUserData[0];
				break;
			default:
				record = { sys_id: sysId, name: "Default record" };
		}

		return HttpResponse.json({ result: record });
	}),

	// POST create table record
	http.post(`${baseUrl}/api/now/table/:table`, async ({ request }) => {
		const body = (await request.json()) as Record<string, unknown>;
		const newRecord = {
			sys_id: "new_record_sys_id_123",
			...body,
			sys_created_on: new Date().toISOString()
		};
		return HttpResponse.json({ result: newRecord }, { status: 201 });
	}),

	// PUT/PATCH update table record
	http.put(`${baseUrl}/api/now/table/:table/:sysId`, async ({ params, request }) => {
		const { sysId } = params;
		const body = (await request.json()) as Record<string, unknown>;
		const updatedRecord = {
			sys_id: sysId,
			...body,
			sys_updated_on: new Date().toISOString()
		};
		return HttpResponse.json({ result: updatedRecord });
	}),

	http.patch(`${baseUrl}/api/now/table/:table/:sysId`, async ({ params, request }) => {
		const { sysId } = params;
		const body = (await request.json()) as Record<string, unknown>;
		const updatedRecord = {
			sys_id: sysId,
			...body,
			sys_updated_on: new Date().toISOString()
		};
		return HttpResponse.json({ result: updatedRecord });
	}),

	// DELETE table record
	http.delete(`${baseUrl}/api/now/table/:table/:sysId`, () => {
		return new HttpResponse(null, { status: 204 });
	}),

	// Token authentication endpoint
	http.post(`${baseUrl}/oauth_token.do`, async ({ request }) => {
		return HttpResponse.json({
			access_token: "mock_access_token_12345",
			refresh_token: "mock_refresh_token_67890",
			scope: "useraccount",
			token_type: "Bearer",
			expires_in: 1799
		});
	})
];

/**
 * Error handlers for testing error scenarios
 */
export const errorHandlers = [
	http.get(`${baseUrl}/api/now/table/error_table`, () => {
		return HttpResponse.json({ error: { message: "Table not found" } }, { status: 404 });
	}),

	http.get(`${baseUrl}/api/now/table/auth_error`, () => {
		return HttpResponse.json(
			{ error: { message: "User Not Authenticated" } },
			{ status: 401 }
		);
	}),

	http.get(`${baseUrl}/api/now/table/server_error`, () => {
		return HttpResponse.json({ error: { message: "Internal Server Error" } }, { status: 500 });
	})
];
