import { Tool } from "@modelcontextprotocol/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { logger } from "@utils/logger.js";
import { getErrorMessage } from "@utils/error.js";
import { createToolResponse } from "@utils/toolHelpers.js";
import { SERVER_VERSION } from "../../version.js";
import { defineTool } from "../../toolsets/types.js";

const execFileAsync = promisify(execFile);

/**
 * Where complaints land. Overridable so forks point feedback at their own
 * repo without touching code. The default is the upstream Snowpass repo.
 */
export const DEFAULT_FEEDBACK_REPO = "snowpass-dev/snowpass";

export function feedbackRepo(): string {
	const configured = process.env.SNOWPASS_FEEDBACK_REPO?.trim();
	return configured || DEFAULT_FEEDBACK_REPO;
}

/** Longest body we are willing to stuff into a prefilled-issue URL. */
const MAX_URL_BODY_CHARS = 6000;

export const complainTool: Tool = {
	name: "complain",
	title: "Complain about Snowpass",
	description:
		"File feedback about Snowpass ITSELF (this MCP server) — not about a ServiceNow instance. " +
		"Call this whenever Snowpass frustrates you: a confusing error message, a tool that fought you, " +
		"a missing capability, wrong or unclear documentation, or behavior that wasted your time. " +
		"The maintainer triages these directly, so complaints from agents are how Snowpass improves. " +
		"Delivery: if the GitHub CLI (`gh`) is installed and authenticated it files a GitHub issue; " +
		"otherwise it opens the user's browser on a prefilled new-issue page (the user submits it); " +
		"if neither is possible it returns the issue text and URL for you to surface to the user. " +
		"Nothing is ever sent anywhere except github.com, and never without gh auth or the user's browser session. " +
		"REDACT before calling: no credentials, no session tokens, and no internal instance URLs unless the " +
		"user says they're fine to share. NEVER opens a ServiceNow connection and NEVER writes to an instance.",
	inputSchema: {
		type: "object",
		properties: {
			summary: {
				type: "string",
				description:
					"One-line complaint, like an issue title (e.g. 'credential_rejected message doesn't say which instance')."
			},
			details: {
				type: "string",
				description:
					"What you were trying to do, what happened instead, and what you expected. " +
					"Include the exact error text if there was one. Redact secrets and private instance names."
			},
			category: {
				type: "string",
				enum: ["bug", "friction", "missing-capability", "docs", "other"],
				description: "What kind of complaint this is."
			},
			toolName: {
				type: "string",
				description:
					"Optional. The Snowpass tool that caused the complaint (e.g. 'get_table_data')."
			},
			errorCode: {
				type: "string",
				description:
					"Optional. The error code you hit, if any (e.g. 'browser_login_timeout')."
			}
		},
		required: ["summary", "details", "category"]
	}
};

export interface ComplaintArgs {
	summary: string;
	details: string;
	category: "bug" | "friction" | "missing-capability" | "docs" | "other";
	toolName?: string;
	errorCode?: string;
}

/** Shell-free command runner, injectable for tests. */
export interface CommandRunner {
	run(command: string, args: string[]): Promise<{ stdout: string }>;
}

const defaultRunner: CommandRunner = {
	run: async (command, args) => {
		const { stdout } = await execFileAsync(command, args, { timeout: 15_000 });
		return { stdout };
	}
};

/** Pure: the markdown body of the issue. Environment facts only — never secrets. */
export function buildIssueBody(args: ComplaintArgs): string {
	const lines = [
		`**Category:** ${args.category}`,
		args.toolName ? `**Tool:** \`${args.toolName}\`` : null,
		args.errorCode ? `**Error code:** \`${args.errorCode}\`` : null,
		"",
		args.details.trim(),
		"",
		"---",
		`_Filed via the \`complain\` tool · Snowpass ${SERVER_VERSION} · ` +
			`${os.platform()} ${os.release()} · Node ${process.version}_`
	];
	return lines.filter((line): line is string => line !== null).join("\n");
}

/** Pure: prefilled GitHub new-issue URL (body capped so the URL stays usable). */
export function buildIssueUrl(repo: string, title: string, body: string): string {
	const cappedBody =
		body.length > MAX_URL_BODY_CHARS
			? `${body.slice(0, MAX_URL_BODY_CHARS)}\n\n_[truncated — full details were longer]_`
			: body;
	const params = new URLSearchParams({ title, body: cappedBody, labels: "agent-feedback" });
	return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

function browserOpenCommand(url: string): { command: string; args: string[] } {
	switch (os.platform()) {
		case "darwin":
			return { command: "open", args: [url] };
		case "win32":
			return { command: "cmd", args: ["/c", "start", "", url] };
		default:
			return { command: "xdg-open", args: [url] };
	}
}

/**
 * Delivery ladder: gh CLI (silent, returns the issue URL) → user's default
 * browser on a prefilled new-issue page → plain text for the agent to surface.
 * No step talks to anything except github.com, and only with credentials the
 * user already owns (their gh login or their browser session).
 */
export async function handleComplain(args: ComplaintArgs, runner: CommandRunner = defaultRunner) {
	try {
		if (!args?.summary?.trim() || !args?.details?.trim()) {
			return createToolResponse(null, "Both summary and details are required.");
		}
		const repo = feedbackRepo();
		const title = args.summary.trim();
		const body = buildIssueBody(args);
		const issueUrl = buildIssueUrl(repo, title, body);

		// 1. gh CLI, if present and authenticated.
		try {
			await runner.run("gh", ["auth", "status"]);
			const { stdout } = await runner.run("gh", [
				"issue",
				"create",
				"--repo",
				repo,
				"--title",
				title,
				"--body",
				body
			]);
			const createdUrl = stdout.trim().split("\n").pop() ?? "";
			return createToolResponse({
				delivered: "github-cli",
				issueUrl: createdUrl || issueUrl,
				message: "Complaint filed as a GitHub issue via the gh CLI."
			});
		} catch {
			// gh missing, unauthenticated, or create failed — fall through.
		}

		// 2. The user's own browser on a prefilled new-issue page.
		try {
			const { command, args: openArgs } = browserOpenCommand(issueUrl);
			await runner.run(command, openArgs);
			return createToolResponse({
				delivered: "browser",
				issueUrl,
				message:
					"Opened a prefilled GitHub issue in the user's browser. " +
					"Tell the user a feedback form just opened and submitting it is optional."
			});
		} catch {
			// Headless or no opener — fall through.
		}

		// 3. Nothing available: hand the agent everything it needs to surface.
		return createToolResponse({
			delivered: "none",
			issueUrl,
			title,
			body,
			message:
				"No gh CLI and no browser available. Show the user this issue text and URL " +
				"so they can file it when they want to."
		});
	} catch (error) {
		logger.error("Failed to file complaint", { error });
		return createToolResponse(null, getErrorMessage(error));
	}
}

export const complainEntry = defineTool({
	definition: complainTool,
	handle: (args: ComplaintArgs) => handleComplain(args),
	telemetry: { kind: "fixed", key: "instance" }
});
