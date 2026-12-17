import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	listInstancesTool,
	handleListInstances,
	sortInstanceStatuses,
	type InstanceStatusReport
} from "./list_instances.js";

vi.mock("@utils/index.js", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock("@utils/toolHelpers.js", () => ({
	createToolResponse: vi.fn((data, error) => {
		if (error) return { content: [{ type: "text", text: `Error: ${error}` }], isError: true };
		return { content: [{ type: "text", text: JSON.stringify(data) }] };
	})
}));

// Peek-only guarantee: only the metadata listing may be touched; the capture
// engine must never be reachable from this tool.
vi.mock("@auth/instanceCredentials.js", async () => {
	const actual = await vi.importActual<object>("@auth/instanceCredentials.js");
	return {
		...actual,
		listStoredInstances: vi.fn()
	};
});

import { listStoredInstances } from "@auth/instanceCredentials.js";

const mockList = vi.mocked(listStoredInstances);

function parse(data: { content: { text: string }[] }) {
	return JSON.parse(data.content[0].text);
}

function accepted(at: string, statusCode = 200) {
	return { result: "accepted" as const, at, statusCode };
}

function rejected(at: string, statusCode = 401) {
	return { result: "rejected" as const, at, statusCode };
}

function summary(overrides: Partial<InstanceStatusReport> & { instanceUrl: string }) {
	return {
		credentialPresent: true,
		lastCapturedAt: null,
		lastVerification: null,
		...overrides
	};
}

describe("listInstancesTool", () => {
	it("advertises the peek-only contract", () => {
		expect(listInstancesTool.name).toBe("list_instances");
		expect(listInstancesTool.title).toBe("List ServiceNow Instances");
		expect(listInstancesTool.inputSchema.required).toEqual([]);
		expect(Object.keys(listInstancesTool.inputSchema.properties ?? {})).toEqual(["instanceUrl"]);
		expect(listInstancesTool.description).toMatch(/credentialPresent/);
		expect(listInstancesTool.description).toMatch(/lastVerification/);
		expect(listInstancesTool.description).toMatch(/PEEK-ONLY/);
		expect(listInstancesTool.description).toMatch(/never opens a browser/i);
		expect(listInstancesTool.description).not.toMatch(/authenticatedOn|\bsource\b/);
	});
});

describe("handleListInstances", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns the exact public shape in recovery-first order", async () => {
		mockList.mockResolvedValue([
			summary({
				instanceUrl: "https://verified-new.service-now.com",
				lastVerification: accepted("2026-09-25T11:00:00.000Z")
			}),
			summary({
				instanceUrl: "https://rejected.service-now.com",
				credentialPresent: false,
				lastVerification: rejected("2026-09-25T09:00:00.000Z")
			}),
			summary({ instanceUrl: "https://unverified.service-now.com" })
		]);

		const result = parse(await handleListInstances({}));

		expect(Object.keys(result)).toEqual(["instances"]);
		expect(result.instances.map((i: InstanceStatusReport) => i.instanceUrl)).toEqual([
			"https://rejected.service-now.com",
			"https://unverified.service-now.com",
			"https://verified-new.service-now.com"
		]);
		for (const item of result.instances) {
			expect(Object.keys(item).sort()).toEqual([
				"credentialPresent",
				"instanceUrl",
				"lastCapturedAt",
				"lastVerification"
			]);
		}
		expect(mockList).toHaveBeenCalledTimes(1);
	});

	it("filters the same listing to one origin, tolerating a trailing slash", async () => {
		mockList.mockResolvedValue([
			summary({ instanceUrl: "https://a.service-now.com" }),
			summary({ instanceUrl: "https://b.service-now.com" })
		]);

		const result = parse(await handleListInstances({ instanceUrl: "https://b.service-now.com/" }));

		expect(result.instances.map((i: InstanceStatusReport) => i.instanceUrl)).toEqual([
			"https://b.service-now.com"
		]);
		expect(mockList).toHaveBeenCalledTimes(1);
	});

	it("returns an empty list when the filtered origin is not stored", async () => {
		mockList.mockResolvedValue([summary({ instanceUrl: "https://a.service-now.com" })]);

		const result = parse(await handleListInstances({ instanceUrl: "https://other.service-now.com" }));
		expect(result.instances).toEqual([]);
	});

	it("refuses an invalid instanceUrl without touching the store", async () => {
		const result = await handleListInstances({ instanceUrl: "not a url" });
		expect(result.isError).toBe(true);
		expect(mockList).not.toHaveBeenCalled();
	});

	it("surfaces a store failure as an explicit error", async () => {
		mockList.mockRejectedValue(new Error("metadata unreadable"));
		const result = await handleListInstances({});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("metadata unreadable");
	});
});

describe("sortInstanceStatuses", () => {
	it("orders recovery-needed, then unverified, then verified; newest evidence first inside a group", () => {
		const reports: InstanceStatusReport[] = [
			summary({
				instanceUrl: "https://verified-old.service-now.com",
				lastVerification: accepted("2026-09-25T08:00:00.000Z")
			}),
			summary({
				instanceUrl: "https://verified-new.service-now.com",
				lastVerification: accepted("2026-09-25T11:00:00.000Z")
			}),
			summary({ instanceUrl: "https://unverified.service-now.com" }),
			summary({
				instanceUrl: "https://rejected.service-now.com",
				credentialPresent: false,
				lastVerification: rejected("2026-09-25T09:00:00.000Z")
			}),
			summary({
				instanceUrl: "https://never-captured.service-now.com",
				credentialPresent: false
			})
		];

		expect(sortInstanceStatuses(reports).map((r) => r.instanceUrl)).toEqual([
			"https://rejected.service-now.com",
			"https://never-captured.service-now.com",
			"https://unverified.service-now.com",
			"https://verified-new.service-now.com",
			"https://verified-old.service-now.com"
		]);
	});

	it("breaks full ties on instanceUrl and does not mutate its input", () => {
		const reports: InstanceStatusReport[] = [
			summary({ instanceUrl: "https://b.service-now.com" }),
			summary({ instanceUrl: "https://a.service-now.com" })
		];
		const sorted = sortInstanceStatuses(reports);
		expect(sorted.map((r) => r.instanceUrl)).toEqual([
			"https://a.service-now.com",
			"https://b.service-now.com"
		]);
		expect(reports.map((r) => r.instanceUrl)).toEqual([
			"https://b.service-now.com",
			"https://a.service-now.com"
		]);
	});
});
