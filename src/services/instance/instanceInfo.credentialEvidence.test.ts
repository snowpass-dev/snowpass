import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { request } from "undici";

vi.mock("undici", () => ({ request: vi.fn() }));

// The capture engine is mocked: no test launches a browser.
vi.mock("../../auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

import { captureInstanceSession } from "../../auth/browserLogin.js";
import {
	clearInstanceCredentialsCache,
	listStoredInstances
} from "../../auth/instanceCredentials.js";
import { resetMetadataCache } from "../../auth/localCredentialStore.js";
import { fetchInstanceProperties } from "./instanceInfo.js";

const ORIGIN = "https://acme.service-now.com";
const mockCapture = vi.mocked(captureInstanceSession);

let stateDir: string;

describe("named-instance action evidence", () => {
	beforeEach(() => {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "snc-mcp-evidence-"));
		process.env.SNOWPASS_STATE_DIR = stateDir;
		resetMetadataCache();
		clearInstanceCredentialsCache();
		mockCapture.mockReset();
		vi.mocked(request).mockReset();
	});

	afterEach(() => {
		delete process.env.SNOWPASS_STATE_DIR;
		resetMetadataCache();
		clearInstanceCredentialsCache();
		fs.rmSync(stateDir, { recursive: true, force: true });
	});

	it("records accepted evidence and exposes it through the next list_instances read", async () => {
		mockCapture.mockResolvedValue({
			instanceUrl: ORIGIN,
			token: "token-1",
			cookie: "JSESSIONID=1",
			generationId: "generation-1",
			capturedAt: "2026-09-25T12:00:00.000Z"
		});

		vi.mocked(request).mockResolvedValue({
			statusCode: 200,
			headers: { "content-type": "application/json" },
			body: {
				json: vi.fn().mockResolvedValue({
					result: [
						{ name: "instance_name", value: "acme" },
						{ name: "instance_id", value: "5a3e9f6493db7a50611eddd548373cae" },
						{ name: "glide.buildtag.last", value: "glide-australia-02-11-2026__patch5w39-09-18-2026" },
						{ name: "glide.builddate.last", value: "09-23-2026_1511" }
					]
				}),
				dump: vi.fn()
			}
		} as any);

		await expect(fetchInstanceProperties(ORIGIN)).resolves.toMatchObject({
			instanceName: "acme",
			instanceId: "5a3e9f6493db7a50611eddd548373cae",
			buildTag: "glide-australia-02-11-2026__patch5w39-09-18-2026"
		});

		const status = await listStoredInstances();
		expect(status).toHaveLength(1);
		expect(status[0]).toMatchObject({
			instanceUrl: ORIGIN,
			credentialPresent: true,
			lastCapturedAt: "2026-09-25T12:00:00.000Z"
		});
		expect(status[0].lastVerification).toMatchObject({
			result: "accepted",
			statusCode: 200
		});
		// Safe metadata only: never a secret, never a generation ID.
		expect(Object.keys(status[0])).not.toContain("generationId");
		expect(JSON.stringify(status)).not.toContain("token-1");
		expect(JSON.stringify(status)).not.toContain("generation-1");
	});
});
