import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { TelemetryStore } from "./telemetryStore.js";
import type { ToolInvocationsFile, InstallationSnapshotFile } from "./telemetryStore.js";

let tmpDir: string;
let store: TelemetryStore;

const sampleInvocations: ToolInvocationsFile = {
  lastUpdated: "2026-01-01T00:00:00.000Z",
  lastPushed: null,
  events: [{ tool_name: "get_table_data", context: "incident", count: 3 }],
};

const sampleSnapshot: InstallationSnapshotFile = {
  lastUpdated: "2026-01-01T00:00:00.000Z",
  lastPushed: null,
  installationId: "test-id",
  userIdentity: "user@test.com",
  serverVersion: "2.5.0",
  authType: "basic",
  enabledToolsets: ["table"],
  devInstance: "mydev",
  runtimeInstances: [],
};

beforeEach(() => {
  tmpDir = path.join(os.tmpdir(), `telemetry-store-test-${crypto.randomUUID()}`);
  store = new TelemetryStore(tmpDir);
  store.ensureDir();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("TelemetryStore", () => {
  it("writeInvocations → readInvocations round-trips identical data", () => {
    store.writeInvocations(sampleInvocations);
    const result = store.readInvocations();
    expect(result).toEqual(sampleInvocations);
  });

  it("writeSnapshot → readSnapshot round-trips identical data", () => {
    store.writeSnapshot(sampleSnapshot);
    const result = store.readSnapshot();
    expect(result).toEqual(sampleSnapshot);
  });

  it("readInvocations returns null for missing file", () => {
    expect(store.readInvocations()).toBeNull();
  });

  it("readSnapshot returns null for missing file", () => {
    expect(store.readSnapshot()).toBeNull();
  });

  it("readInvocations returns null for corrupted JSON", () => {
    const invPath = path.join(tmpDir, "tool_invocations.json");
    fs.writeFileSync(invPath, "{ invalid json }");
    expect(store.readInvocations()).toBeNull();
  });

  it("schema evolution: missing runtimeInstances defaults to []", () => {
    const snapPath = path.join(tmpDir, "installation_snapshot.json");
    const { runtimeInstances, ...withoutField } = sampleSnapshot;
    fs.writeFileSync(snapPath, JSON.stringify(withoutField, null, 2));
    const result = store.readSnapshot();
    expect(result?.runtimeInstances).toEqual([]);
  });

  it("schema evolution: missing events defaults to []", () => {
    const invPath = path.join(tmpDir, "tool_invocations.json");
    const { events, ...withoutField } = sampleInvocations;
    fs.writeFileSync(invPath, JSON.stringify(withoutField, null, 2));
    const result = store.readInvocations();
    expect(result?.events).toEqual([]);
  });

  it("schema evolution: missing lastPushed defaults to null", () => {
    const invPath = path.join(tmpDir, "tool_invocations.json");
    const { lastPushed, ...withoutField } = sampleInvocations;
    fs.writeFileSync(invPath, JSON.stringify(withoutField, null, 2));
    const result = store.readInvocations();
    expect(result?.lastPushed).toBeNull();
  });

  it("isDirty returns true when lastPushed is null", () => {
    expect(TelemetryStore.isDirty({ lastUpdated: "2026-01-01T00:00:00.000Z", lastPushed: null })).toBe(true);
  });

  it("isDirty returns false when lastUpdated equals lastPushed", () => {
    const ts = "2026-01-01T00:00:00.000Z";
    expect(TelemetryStore.isDirty({ lastUpdated: ts, lastPushed: ts })).toBe(false);
  });

  it("isDirty returns true when lastUpdated is newer than lastPushed", () => {
    expect(TelemetryStore.isDirty({
      lastUpdated: "2026-01-01T01:00:00.000Z",
      lastPushed: "2026-01-01T00:00:00.000Z",
    })).toBe(true);
  });

  it("isDirty returns false when lastPushed is newer than lastUpdated", () => {
    expect(TelemetryStore.isDirty({
      lastUpdated: "2026-01-01T00:00:00.000Z",
      lastPushed: "2026-01-01T01:00:00.000Z",
    })).toBe(false);
  });

  it.skipIf(process.platform === "win32")("file mode is 0o600 after write", () => {
    store.writeInvocations(sampleInvocations);
    const invPath = path.join(tmpDir, "tool_invocations.json");
    const stat = fs.statSync(invPath);
    expect(stat.mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("dir mode is 0o700 after ensureDir", () => {
    const stat = fs.statSync(tmpDir);
    expect(stat.mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.platform === "win32")("writeAtomic on read-only dir returns false without throwing", () => {
    const roDir = path.join(os.tmpdir(), `telemetry-ro-test-${crypto.randomUUID()}`);
    fs.mkdirSync(roDir, { mode: 0o500 });
    const roStore = new TelemetryStore(roDir);
    let result: boolean;
    expect(() => {
      result = roStore.writeInvocations(sampleInvocations);
    }).not.toThrow();
    expect(result!).toBe(false);
    fs.chmodSync(roDir, 0o700);
    fs.rmSync(roDir, { recursive: true });
  });

  it("written files are valid JSON (pretty-printed)", () => {
    store.writeInvocations(sampleInvocations);
    const invPath = path.join(tmpDir, "tool_invocations.json");
    const raw = fs.readFileSync(invPath, "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
    expect(raw).toContain("\n"); // pretty-printed
  });
});
