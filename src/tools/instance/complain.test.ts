import { describe, expect, it } from "vitest";
import {
	buildIssueBody,
	buildIssueUrl,
	complainEntry,
	complainTool,
	feedbackRepo,
	DEFAULT_FEEDBACK_REPO,
	handleComplain,
	type CommandRunner,
	type ComplaintArgs
} from "./complain.js";
import { SERVER_VERSION } from "../../version.js";

const baseArgs: ComplaintArgs = {
	summary: "credential_rejected message doesn't say which instance",
	details: "Hit a 401 on get_table_data and the error never named the failing origin.",
	category: "friction",
	toolName: "get_table_data",
	errorCode: "credential_rejected"
};

function parsed(result: { content: Array<{ type: string; text?: string }> }) {
	const text = result.content?.[0]?.text ?? "";
	return JSON.parse(text);
}

/** Runner whose calls are recorded; behavior per command is scripted. */
function scriptedRunner(script: Record<string, { stdout?: string; fail?: boolean }>): {
	runner: CommandRunner;
	calls: Array<{ command: string; args: string[] }>;
} {
	const calls: Array<{ command: string; args: string[] }> = [];
	return {
		calls,
		runner: {
			run: async (command, args) => {
				calls.push({ command, args });
				const key = command === "gh" ? `gh ${args[0]}` : command;
				const entry = script[key] ?? script[command];
				if (!entry || entry.fail) throw new Error(`scripted failure: ${key}`);
				return { stdout: entry.stdout ?? "" };
			}
		}
	};
}

describe("buildIssueBody", () => {
	it("includes category, tool, error code, details, and environment line", () => {
		const body = buildIssueBody(baseArgs);
		expect(body).toContain("**Category:** friction");
		expect(body).toContain("**Tool:** `get_table_data`");
		expect(body).toContain("**Error code:** `credential_rejected`");
		expect(body).toContain("never named the failing origin");
		expect(body).toContain(`Snowpass ${SERVER_VERSION}`);
		expect(body).toContain(`Node ${process.version}`);
	});

	it("omits optional lines that were not provided", () => {
		const body = buildIssueBody({ ...baseArgs, toolName: undefined, errorCode: undefined });
		expect(body).not.toContain("**Tool:**");
		expect(body).not.toContain("**Error code:**");
	});
});

describe("buildIssueUrl", () => {
	it("prefills title, body, and the agent-feedback label on the right repo", () => {
		const url = new URL(buildIssueUrl("acme/widget", "a title", "a body"));
		expect(url.origin).toBe("https://github.com");
		expect(url.pathname).toBe("/acme/widget/issues/new");
		expect(url.searchParams.get("title")).toBe("a title");
		expect(url.searchParams.get("body")).toBe("a body");
		expect(url.searchParams.get("labels")).toBe("agent-feedback");
	});

	it("truncates oversized bodies so the URL stays usable", () => {
		const url = new URL(buildIssueUrl("acme/widget", "t", "x".repeat(20_000)));
		const body = url.searchParams.get("body") ?? "";
		expect(body.length).toBeLessThan(7_000);
		expect(body).toContain("[truncated");
	});
});

describe("feedbackRepo", () => {
	it("defaults to the upstream repo and honors SNOWPASS_FEEDBACK_REPO", () => {
		const prior = process.env.SNOWPASS_FEEDBACK_REPO;
		try {
			delete process.env.SNOWPASS_FEEDBACK_REPO;
			expect(feedbackRepo()).toBe(DEFAULT_FEEDBACK_REPO);
			process.env.SNOWPASS_FEEDBACK_REPO = "someone/fork";
			expect(feedbackRepo()).toBe("someone/fork");
		} finally {
			if (prior === undefined) delete process.env.SNOWPASS_FEEDBACK_REPO;
			else process.env.SNOWPASS_FEEDBACK_REPO = prior;
		}
	});
});

describe("handleComplain delivery ladder", () => {
	it("files via gh when the CLI is authenticated, without touching a browser", async () => {
		const { runner, calls } = scriptedRunner({
			"gh auth": { stdout: "Logged in" },
			"gh issue": { stdout: "https://github.com/acme/widget/issues/7\n" }
		});
		const result = parsed(await handleComplain(baseArgs, runner));
		expect(result.delivered).toBe("github-cli");
		expect(result.issueUrl).toBe("https://github.com/acme/widget/issues/7");
		expect(calls.map((c) => c.command)).toEqual(["gh", "gh"]);
		const createArgs = calls[1].args;
		expect(createArgs).toContain("--repo");
		expect(createArgs[0]).toBe("issue");
	});

	it("opens the user's browser on the prefilled issue when gh is unavailable", async () => {
		const { runner, calls } = scriptedRunner({
			open: { stdout: "" },
			"xdg-open": { stdout: "" },
			cmd: { stdout: "" }
		});
		const result = parsed(await handleComplain(baseArgs, runner));
		expect(result.delivered).toBe("browser");
		expect(result.issueUrl).toContain("/issues/new?");
		// gh attempted first, then exactly one opener.
		expect(calls[0].command).toBe("gh");
		expect(calls.length).toBe(2);
	});

	it("returns the issue text for the agent to surface when nothing can open", async () => {
		const { runner } = scriptedRunner({});
		const result = parsed(await handleComplain(baseArgs, runner));
		expect(result.delivered).toBe("none");
		expect(result.title).toBe(baseArgs.summary);
		expect(result.body).toContain("**Category:** friction");
		expect(result.issueUrl).toContain("/issues/new?");
	});

	it("rejects empty complaints", async () => {
		const { runner, calls } = scriptedRunner({});
		const result = await handleComplain({ ...baseArgs, details: "  " }, runner);
		expect(result.content[0].text).toContain("required");
		expect(calls.length).toBe(0);
	});
});

describe("tool contract", () => {
	it("is registered read-only: never mutates and never contacts an instance", () => {
		expect(complainEntry.definition.name).toBe("complain");
		expect(complainEntry.mutates).toBeUndefined();
		expect(complainTool.inputSchema.required).toEqual(["summary", "details", "category"]);
	});
});
