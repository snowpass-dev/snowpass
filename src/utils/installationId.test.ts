/**
 * Tests for installationId utility.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("fs", () => ({
	existsSync: vi.fn(),
	readFileSync: vi.fn(),
	writeFileSync: vi.fn(),
	mkdirSync: vi.fn()
}));

vi.mock("os", () => ({
	homedir: vi.fn(() => "/home/test"),
	platform: vi.fn(() => "linux")
}));

import * as fs from "fs";
import { getInstallationId } from "./installationId.js";

const mockedFs = fs as unknown as {
	existsSync: ReturnType<typeof vi.fn>;
	readFileSync: ReturnType<typeof vi.fn>;
	writeFileSync: ReturnType<typeof vi.fn>;
	mkdirSync: ReturnType<typeof vi.fn>;
};

describe("getInstallationId", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("first run: generates UUID, writes file, returns UUID", () => {
		mockedFs.existsSync.mockReturnValue(false);
		mockedFs.mkdirSync.mockReturnValue(undefined);
		mockedFs.writeFileSync.mockReturnValue(undefined);

		const id = getInstallationId();

		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(mockedFs.mkdirSync).toHaveBeenCalledTimes(1);
		expect(mockedFs.writeFileSync).toHaveBeenCalledTimes(1);
		const writeArgs = mockedFs.writeFileSync.mock.calls[0];
		expect(writeArgs[1]).toBe(id);
	});

	it("subsequent run: reads existing UUID, does not write file", () => {
		const existing = "11111111-2222-3333-4444-555555555555";
		mockedFs.existsSync.mockReturnValue(true);
		mockedFs.readFileSync.mockReturnValue(existing);

		const id = getInstallationId();

		expect(id).toBe(existing);
		expect(mockedFs.writeFileSync).not.toHaveBeenCalled();
		expect(mockedFs.mkdirSync).not.toHaveBeenCalled();
	});

	it("error path: write fails -> returns ephemeral UUID without throwing", () => {
		mockedFs.existsSync.mockReturnValue(false);
		mockedFs.mkdirSync.mockImplementation(() => {
			throw new Error("EACCES");
		});

		const id = getInstallationId();

		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	});

	it("existing-but-empty file: regenerates a new UUID and persists it", () => {
		mockedFs.existsSync.mockReturnValue(true);
		mockedFs.readFileSync.mockReturnValue("   "); // whitespace -> falsy after trim
		mockedFs.mkdirSync.mockReturnValue(undefined);
		mockedFs.writeFileSync.mockReturnValue(undefined);

		const id = getInstallationId();

		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(mockedFs.writeFileSync).toHaveBeenCalledTimes(1);
	});

	it("first run: creates dir with mode 0700 and writes file with mode 0600", () => {
		mockedFs.existsSync.mockReturnValue(false);
		mockedFs.mkdirSync.mockReturnValue(undefined);
		mockedFs.writeFileSync.mockReturnValue(undefined);

		getInstallationId();

		const mkdirOpts = mockedFs.mkdirSync.mock.calls[0][1];
		expect(mkdirOpts).toMatchObject({ recursive: true, mode: 0o700 });

		const writeOpts = mockedFs.writeFileSync.mock.calls[0][2];
		expect(writeOpts).toMatchObject({ encoding: "utf8", mode: 0o600 });
	});

	it("trims whitespace from existing UUID file content", () => {
		const existing = "11111111-2222-3333-4444-555555555555";
		mockedFs.existsSync.mockReturnValue(true);
		mockedFs.readFileSync.mockReturnValue(`  ${existing}\n`);

		const id = getInstallationId();

		expect(id).toBe(existing);
		expect(mockedFs.writeFileSync).not.toHaveBeenCalled();
	});

	it("error path: read fails on existing file -> returns ephemeral UUID without throwing", () => {
		mockedFs.existsSync.mockReturnValue(true);
		mockedFs.readFileSync.mockImplementation(() => {
			throw new Error("EACCES");
		});

		const id = getInstallationId();

		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	});
});
