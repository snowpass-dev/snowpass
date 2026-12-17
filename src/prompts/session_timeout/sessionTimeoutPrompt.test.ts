/**
 * Session timeout prompt content tests
 */
import { describe, it, expect } from "vitest";
import { sessionTimeoutPromptMcp } from "./index.js";
import { sessionTimeoutPrompt } from "./sessionTimeoutPrompt.js";

const IN_SCOPE = [
	"glide.ui.session_timeout",
	"glide.guest.session_timeout",
	"glide.unauthorized.session_timeout",
	"glide.ui.active.session.life_span",
	"glide.guest.active.session.life_span",
	"glide.integrations.active.session.life_span"
];

const EXCLUDED = [
	"glide.ui.session_timeleft",
	"glide.ui.active.session_timeleft",
	"com.glide.cs.guest_session_cookie_max_age",
	"glide.ui.user_cookie.life_span_in_days",
	"glide.ui.user_cookie.max_life_span_in_days",
	"com.glide.cs.conversation_idle_timeout",
	"com.glide.cs.b2b_conversation_idle_timeout",
	"com.glide.cs.nextwave_conversation_idle_timeout",
	"com.glide.cs.conversation_max_idle_age",
	"glide.integration.session_timeout"
];

describe("session timeout prompt content", () => {
	it("is registered with the expected MCP shape", () => {
		expect(sessionTimeoutPromptMcp.name).toBe("session_timeout_one_day");
		expect(sessionTimeoutPromptMcp.messages[0].content.text).toBe(sessionTimeoutPrompt);
	});

	it("lists every in-scope property", () => {
		for (const name of IN_SCOPE) {
			expect(sessionTimeoutPrompt).toContain(`\`${name}\``);
		}
	});

	it("lists every explicit exclusion as out of scope", () => {
		for (const name of EXCLUDED) {
			expect(sessionTimeoutPrompt).toContain(`\`${name}\``);
		}
		expect(sessionTimeoutPrompt).toMatch(/Never create it/);
	});

	it("states the unit conversion rules and string writes", () => {
		expect(sessionTimeoutPrompt).toContain("target_minutes * 60");
		expect(sessionTimeoutPrompt).toContain("target_minutes * 60000");
		expect(sessionTimeoutPrompt).toMatch(/as a string/);
	});

	it("includes the life_span and guest-memory warnings", () => {
		expect(sessionTimeoutPrompt).toMatch(/life_span/);
		expect(sessionTimeoutPrompt).toMatch(/guest session memory/);
	});

	it("requires a confirmed non-production target at the top of the prompt", () => {
		const stopIndex = sessionTimeoutPrompt.indexOf("STOP: only run this on a non-production instance");
		const scopeIndex = sessionTimeoutPrompt.indexOf("## In-scope properties");
		expect(stopIndex).toBeGreaterThan(-1);
		expect(stopIndex).toBeLessThan(scopeIndex);
		expect(sessionTimeoutPrompt).toMatch(/production or shared instance/);
		expect(sessionTimeoutPrompt).toContain("get_instance_info");
	});

	it("writes only with update_table_record and stops on the first failed write", () => {
		expect(sessionTimeoutPrompt).toContain("update_table_record");
		expect(sessionTimeoutPrompt).toMatch(/Stop at the first failed write/);
		expect(sessionTimeoutPrompt).toMatch(/Do not try another route/);
	});

	it("does not hard-code instance hosts, credentials or sys_ids", () => {
		expect(sessionTimeoutPrompt).not.toMatch(/[a-z0-9-]+\.service-now\.com/i);
		expect(sessionTimeoutPrompt).not.toMatch(/\b[0-9a-f]{32}\b/);
	});
});
