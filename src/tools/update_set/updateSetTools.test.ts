/**
 * update_set tool tests
 *
 * Seam: the update-set service module and the scope resolver, mocked
 * wholesale. The tests pin the payload each tool hands the service, the shape
 * it returns, and the write-safety flags on every entry.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";

vi.mock("../../services/updateset/index.js", () => ({
	getCurrentUpdateSet: vi.fn(),
	listUpdateSets: vi.fn(),
	createUpdateSet: vi.fn(),
	switchUpdateSet: vi.fn(),
	completeUpdateSet: vi.fn(),
	previewUpdateSet: vi.fn(),
	findUpdateSetsByName: vi.fn()
}));

vi.mock("@utils/scopeResolver.js", () => ({
	resolveScopeToSysId: vi.fn()
}));

import {
	completeUpdateSet,
	createUpdateSet,
	findUpdateSetsByName,
	getCurrentUpdateSet,
	listUpdateSets,
	previewUpdateSet,
	switchUpdateSet
} from "../../services/updateset/index.js";
import { resolveScopeToSysId } from "@utils/scopeResolver.js";
import { handleGetCurrentUpdateSet, getCurrentUpdateSetEntry } from "./getCurrentUpdateSet.js";
import { handleListUpdateSets, listUpdateSetsEntry } from "./listUpdateSets.js";
import { handleCreateUpdateSet, createUpdateSetEntry } from "./createUpdateSet.js";
import { handleSwitchUpdateSet, switchUpdateSetEntry } from "./switchUpdateSet.js";
import { handleCompleteUpdateSet, completeUpdateSetEntry } from "./completeUpdateSet.js";
import { handlePreviewUpdateSet, previewUpdateSetEntry } from "./previewUpdateSet.js";
import { updateSetToolset } from "./index.js";

const serviceMock = {
	getCurrentUpdateSet: getCurrentUpdateSet as Mock,
	listUpdateSets: listUpdateSets as Mock,
	createUpdateSet: createUpdateSet as Mock,
	switchUpdateSet: switchUpdateSet as Mock,
	completeUpdateSet: completeUpdateSet as Mock,
	previewUpdateSet: previewUpdateSet as Mock,
	findUpdateSetsByName: findUpdateSetsByName as Mock
};

const resolveMock = resolveScopeToSysId as Mock;

/** Parse the JSON payload out of a tool result. */
function payload(result: { content: unknown[]; isError?: boolean }) {
	return JSON.parse((result.content[0] as { text: string }).text);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("update_set toolset", () => {
	it("registers the six tools in order, all default-enabled and grouped under update_set", () => {
		expect(updateSetToolset.id).toBe("update_set");
		expect(updateSetToolset.defaultEnabled).toBe(true);
		expect(updateSetToolset.tools.map((tool) => tool.definition.name)).toEqual([
			"get_current_update_set",
			"list_update_sets",
			"create_update_set",
			"switch_update_set",
			"complete_update_set",
			"preview_update_set"
		]);
		for (const tool of updateSetToolset.tools) {
			expect(tool.telemetry).toEqual({ kind: "fixed", key: "update_set" });
			expect(tool.definition.inputSchema.properties).toHaveProperty("instanceUrl");
		}
	});

	it("marks exactly the writing tools as mutating, with no table guard", () => {
		const mutating = updateSetToolset.tools
			.filter((tool) => tool.mutates)
			.map((tool) => tool.definition.name);
		expect(mutating).toEqual(["create_update_set", "switch_update_set", "complete_update_set"]);
		for (const tool of updateSetToolset.tools.filter((entry) => entry.mutates)) {
			expect(tool.writeGuard).toBe("none");
		}
	});

	it("states the privilege and the per-user effect in the descriptions", () => {
		for (const tool of updateSetToolset.tools) {
			expect(tool.definition.description).toMatch(/admin or import_admin/);
		}
		expect(switchUpdateSetEntry.definition.description).toMatch(/only the calling user/);
		expect(completeUpdateSetEntry.definition.description).toMatch(
			/preference pointing at a completed set/
		);
	});

	it("states that capture follows the credential session, not the stored preference", () => {
		const switchDescription = switchUpdateSetEntry.definition.description ?? "";
		expect(switchDescription).toContain("sys_update_set preference");
		expect(switchDescription).toContain("credential session");
		expect(switchDescription).toContain("preview_update_set");
		const readDescription = getCurrentUpdateSetEntry.definition.description ?? "";
		expect(readDescription).toContain("stored preference");
		expect(readDescription).toContain("credential session");
	});
});

describe("get_current_update_set", () => {
	it("returns the resolution untouched", async () => {
		const resolution = {
			current: { sys_id: "set-1", name: "Deploy" },
			source: "preference"
		};
		serviceMock.getCurrentUpdateSet.mockResolvedValue(resolution);

		const result = await handleGetCurrentUpdateSet({ instanceUrl: "https://acme.service-now.com" });

		expect(serviceMock.getCurrentUpdateSet).toHaveBeenCalledWith("https://acme.service-now.com");
		expect(payload(result)).toEqual(resolution);
		expect(getCurrentUpdateSetEntry.mutates).toBeUndefined();
	});

	it("reports a service failure as a tool error", async () => {
		serviceMock.getCurrentUpdateSet.mockRejectedValue(new Error("no access"));

		const result = await handleGetCurrentUpdateSet({});

		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toBe("Error: no access");
	});
});

describe("list_update_sets", () => {
	it("passes the filters through and wraps the list with a count", async () => {
		serviceMock.listUpdateSets.mockResolvedValue([{ sys_id: "set-1", name: "Deploy" }]);

		const result = await handleListUpdateSets({
			state: "in progress",
			query: "nameLIKEDeploy",
			limit: 5,
			instanceUrl: "https://acme.service-now.com"
		});

		expect(serviceMock.listUpdateSets).toHaveBeenCalledWith(
			{ state: "in progress", query: "nameLIKEDeploy", limit: 5 },
			"https://acme.service-now.com"
		);
		expect(payload(result)).toEqual({
			count: 1,
			update_sets: [{ sys_id: "set-1", name: "Deploy" }]
		});
		expect(listUpdateSetsEntry.mutates).toBeUndefined();
	});
});

describe("create_update_set", () => {
	it("resolves the application scope name and passes its sys_id", async () => {
		resolveMock.mockResolvedValue("app-1");
		serviceMock.createUpdateSet.mockResolvedValue({
			sys_id: "set-new",
			name: "Deploy",
			state: "in progress",
			application: "app-1"
		});

		const result = await handleCreateUpdateSet({
			name: "Deploy",
			description: "notes",
			application_scope: "My App",
			instanceUrl: "https://acme.service-now.com"
		});

		expect(resolveMock).toHaveBeenCalledWith("My App", "https://acme.service-now.com");
		expect(serviceMock.createUpdateSet).toHaveBeenCalledWith(
			{ name: "Deploy", description: "notes", applicationSysId: "app-1" },
			"https://acme.service-now.com"
		);
		expect(payload(result)).toEqual({
			success: true,
			update_set: {
				sys_id: "set-new",
				name: "Deploy",
				state: "in progress",
				application: "app-1"
			}
		});
	});

	it("creates an unscoped set when no scope is given", async () => {
		serviceMock.createUpdateSet.mockResolvedValue({ sys_id: "set-new", name: "Deploy" });

		await handleCreateUpdateSet({ name: "Deploy" });

		expect(resolveMock).not.toHaveBeenCalled();
		expect(serviceMock.createUpdateSet).toHaveBeenCalledWith(
			{ name: "Deploy", description: undefined, applicationSysId: undefined },
			undefined
		);
	});

	it("refuses to create when the scope cannot be resolved", async () => {
		resolveMock.mockResolvedValue(undefined);

		const result = await handleCreateUpdateSet({ name: "Deploy", application_scope: "Nope" });

		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain('"Nope"');
		expect((result.content[0] as { text: string }).text).toContain("sys_id");
		expect(serviceMock.createUpdateSet).not.toHaveBeenCalled();
	});
});

describe("switch_update_set", () => {
	it("switches by sys_id without a name lookup", async () => {
		serviceMock.switchUpdateSet.mockResolvedValue({ previous: "set-old", current: "set-new" });

		const result = await handleSwitchUpdateSet({ sys_id: "set-new" });

		expect(serviceMock.findUpdateSetsByName).not.toHaveBeenCalled();
		expect(serviceMock.switchUpdateSet).toHaveBeenCalledWith("set-new", undefined);
		expect(payload(result)).toMatchObject({ success: true, previous: "set-old", current: "set-new" });
	});

	it("switches to the one set matching an exact name", async () => {
		serviceMock.findUpdateSetsByName.mockResolvedValue([{ sys_id: "set-7", name: "Deploy 7" }]);
		serviceMock.switchUpdateSet.mockResolvedValue({ previous: null, current: "set-7" });

		const result = await handleSwitchUpdateSet({
			name: "Deploy 7",
			instanceUrl: "https://acme.service-now.com"
		});

		expect(serviceMock.findUpdateSetsByName).toHaveBeenCalledWith(
			"Deploy 7",
			"https://acme.service-now.com"
		);
		expect(serviceMock.switchUpdateSet).toHaveBeenCalledWith(
			"set-7",
			"https://acme.service-now.com"
		);
		expect(payload(result).current).toBe("set-7");
	});

	it("reports an unknown name and switches nothing", async () => {
		serviceMock.findUpdateSetsByName.mockResolvedValue([]);

		const result = await handleSwitchUpdateSet({ name: "Ghost" });

		expect((result.content[0] as { text: string }).text).toBe('Error: No update set named "Ghost".');
		expect(serviceMock.switchUpdateSet).not.toHaveBeenCalled();
	});

	it("refuses an ambiguous name and asks for sys_id", async () => {
		serviceMock.findUpdateSetsByName.mockResolvedValue([
			{ sys_id: "set-1", name: "Deploy" },
			{ sys_id: "set-2", name: "Deploy" }
		]);

		const result = await handleSwitchUpdateSet({ name: "Deploy" });

		expect(result.isError).toBe(true);
		expect((result.content[0] as { text: string }).text).toContain("sys_id");
		expect(serviceMock.switchUpdateSet).not.toHaveBeenCalled();
	});

	it("requires one of sys_id or name", async () => {
		const result = await handleSwitchUpdateSet({});

		expect(result.isError).toBe(true);
		expect(serviceMock.switchUpdateSet).not.toHaveBeenCalled();
	});
});

describe("complete_update_set", () => {
	it("returns the set with the warning that the preference still points at it", async () => {
		serviceMock.completeUpdateSet.mockResolvedValue({
			sys_id: "set-1",
			name: "Wip",
			state: "complete"
		});

		const result = await handleCompleteUpdateSet({
			sys_id: "set-1",
			instanceUrl: "https://acme.service-now.com"
		});

		expect(serviceMock.completeUpdateSet).toHaveBeenCalledWith(
			"set-1",
			"https://acme.service-now.com"
		);
		const body = payload(result);
		expect(body.update_set).toEqual({ sys_id: "set-1", name: "Wip", state: "complete" });
		expect(body.note).toMatch(/preference can still point at this completed set/);
	});
});

describe("preview_update_set", () => {
	it("returns the preview payload", async () => {
		const preview = {
			sys_id: "set-1",
			counts: { total: 0, by_action: {}, by_target_table: {} },
			entries: [],
			truncated: false,
			note: "preview only"
		};
		serviceMock.previewUpdateSet.mockResolvedValue(preview);

		const result = await handlePreviewUpdateSet({ sys_id: "set-1" });

		expect(serviceMock.previewUpdateSet).toHaveBeenCalledWith("set-1", undefined);
		expect(payload(result)).toEqual(preview);
		expect(previewUpdateSetEntry.mutates).toBeUndefined();
	});
});
