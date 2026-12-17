/**
 * reauthenticate_instance: on-demand re-authentication of one origin through
 * the interactive browser login. The credential service is mocked — no test
 * opens a browser.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("@auth/instanceCredentials.js", async () => {
	const actual = await vi.importActual<object>("@auth/instanceCredentials.js");
	return {
		...actual,
		reauthenticateInstanceInteractively: vi.fn()
	};
});

import {
	reauthenticateInstanceTool,
	handleReauthenticateInstance
} from "./reauthenticateInstance.js";
import { reauthenticateInstanceInteractively } from "@auth/instanceCredentials.js";

const mockReauth = vi.mocked(reauthenticateInstanceInteractively);

const ORIGIN = "https://acme.service-now.com";
const CAPTURED_AT = "2026-09-25T12:00:00.000Z";

async function run(instanceUrl: string | undefined) {
	const result = await handleReauthenticateInstance({ instanceUrl });
	if (result.isError) return { error: result.content[0].text as string };
	return JSON.parse(result.content[0].text);
}

beforeEach(() => {
	vi.clearAllMocks();
	mockReauth.mockResolvedValue({
		instanceUrl: ORIGIN,
		credentialPresent: true,
		lastCapturedAt: CAPTURED_AT,
		lastVerification: null
	});
});

describe("reauthenticateInstanceTool", () => {
	it("requires instanceUrl and explains the interactive login", () => {
		expect(reauthenticateInstanceTool.name).toBe("reauthenticate_instance");
		expect(reauthenticateInstanceTool.inputSchema.required).toEqual(["instanceUrl"]);
		expect(reauthenticateInstanceTool.description).toMatch(/browser login window/i);
		expect(reauthenticateInstanceTool.description).toMatch(/get_instance_info/);
		expect(reauthenticateInstanceTool.description).not.toMatch(/pinned|extension/i);
	});
});

describe("handleReauthenticateInstance", () => {
	it("runs the interactive login for the normalized origin and reports the capture", async () => {
		const result = await run(`${ORIGIN}/`);

		expect(mockReauth).toHaveBeenCalledWith(ORIGIN);
		expect(result.success).toBe(true);
		expect(result.status).toBe("reauthenticated");
		expect(result.instanceUrl).toBe(ORIGIN);
		expect(result.lastCapturedAt).toBe(CAPTURED_AT);
		expect(result.message).toMatch(/get_instance_info/);
	});

	it("refuses an invalid or missing instanceUrl without opening anything", async () => {
		for (const bad of [undefined, "", "not a url", "ftp://x.example"]) {
			const result = await run(bad);
			expect(result.error).toMatch(/Invalid instanceUrl/);
		}
		expect(mockReauth).not.toHaveBeenCalled();
	});

	it("surfaces a failed or abandoned login as an error", async () => {
		mockReauth.mockRejectedValueOnce(
			new Error('browser_login_timeout: no completed login on https://acme.service-now.com')
		);
		const result = await run(ORIGIN);
		expect(result.error).toMatch(/browser_login_timeout/);
	});
});
