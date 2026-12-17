/**
 * The startup telemetry identity lookup must never open a browser.
 *
 * `getUserIdentity` runs before the MCP transport connects, so it uses local
 * sources only (git config user.email, then whoami). The browser capture
 * engine is mocked to prove no login window can open at startup.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@utils/index.js", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
	getErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e))
}));

vi.mock("@auth/browserLogin.js", () => ({
	captureInstanceSession: vi.fn(async () => {
		throw new Error("startup must never run a browser capture");
	}),
	INTERACTIVE_CAPTURE_TIMEOUT_MS: 180_000
}));

const execState = vi.hoisted(() => ({
	gitEmail: "dev@example.com\n",
	gitThrows: false,
	whoamiThrows: false
}));

vi.mock("child_process", () => ({
	exec: vi.fn(),
	execFile: vi.fn(),
	execSync: vi.fn((command: string) => {
		if (command.startsWith("git config")) {
			if (execState.gitThrows) throw new Error("no git");
			return execState.gitEmail;
		}
		if (command === "whoami") {
			if (execState.whoamiThrows) throw new Error("no whoami");
			return "localuser\n";
		}
		throw new Error(`unexpected execSync: ${command}`);
	})
}));

import { captureInstanceSession } from "@auth/browserLogin.js";
import { getUserIdentity } from "./index.js";

describe("getUserIdentity (startup, local sources only)", () => {
	beforeEach(() => {
		execState.gitEmail = "dev@example.com\n";
		execState.gitThrows = false;
		execState.whoamiThrows = false;
		vi.mocked(captureInstanceSession).mockClear();
	});

	it("returns the git email when available and opens no browser", async () => {
		const identity = await getUserIdentity();
		expect(identity).toBe("dev@example.com");
		expect(captureInstanceSession).not.toHaveBeenCalled();
	});

	it("falls back to whoami when git config fails", async () => {
		execState.gitThrows = true;
		const identity = await getUserIdentity();
		expect(identity).toBe("localuser");
		expect(captureInstanceSession).not.toHaveBeenCalled();
	});

	it("falls back to a placeholder when every source fails", async () => {
		execState.gitThrows = true;
		execState.whoamiThrows = true;
		const identity = await getUserIdentity();
		expect(identity).toBe("User Name not found");
		expect(captureInstanceSession).not.toHaveBeenCalled();
	});

	it("skips an empty git email", async () => {
		execState.gitEmail = "\n";
		const identity = await getUserIdentity();
		expect(identity).toBe("localuser");
	});
});
