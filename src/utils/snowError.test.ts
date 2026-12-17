/**
 * ServiceNow error body reader unit tests
 */
import { describe, it, expect, vi } from "vitest";
import { describeServiceNowError } from "./snowError.js";

function responseWithJson(statusCode: number, json: () => Promise<unknown>) {
	return { statusCode, body: { json: vi.fn(json) } };
}

describe("describeServiceNowError", () => {
	it("should report the platform message and detail", async () => {
		const body = {
			error: {
				message: "Data Policy Exception",
				detail: "Fields are mandatory: assignment_group"
			},
			status: "400"
		};

		const description = await describeServiceNowError(
			responseWithJson(400, () => Promise.resolve(body))
		);

		expect(description).toBe(
			"ServiceNow API error: 400 - Data Policy Exception - Fields are mandatory: assignment_group"
		);
	});

	it("should report the status and raw body when there is no error envelope", async () => {
		const description = await describeServiceNowError(
			responseWithJson(403, () => Promise.resolve({ result: "nope" }))
		);

		expect(description).toContain("403");
		expect(description).toContain('"result":"nope"');
	});

	it("should report a non-JSON body without throwing", async () => {
		const description = await describeServiceNowError(
			responseWithJson(400, () =>
				Promise.reject(new SyntaxError(`Unexpected token '<', "<html>"... is not valid JSON`))
			)
		);

		expect(description).toContain("400");
		expect(description).toContain("not JSON");
	});

	it("should use the message alone when there is no detail", async () => {
		const description = await describeServiceNowError(
			responseWithJson(404, () =>
				Promise.resolve({ error: { message: "  Record not found  " } })
			)
		);

		expect(description).toBe("ServiceNow API error: 404 - Record not found");
	});
});
