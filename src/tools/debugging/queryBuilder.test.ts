/**
 * Pure query/time logic for the debugging toolset — no HTTP, no mocks.
 */
import { describe, expect, it } from "vitest";
import {
	buildEccQueueQuery,
	buildEmailLogQuery,
	buildScheduledJobsQuery,
	buildSystemLogsQuery,
	buildTransactionLogsQuery,
	clampSinceMinutes,
	normalizeAbsoluteTime,
	staleTriggerNote,
	timeWindowClause,
	toFiniteNumber
} from "./queryBuilder.js";

const ISO = "2026-10-07T15:00:00Z";
const NAIVE = "2026-10-07 15:00:00";

describe("normalizeAbsoluteTime", () => {
	it("normalizes ISO Z to unzoned UTC", () => {
		expect(normalizeAbsoluteTime(ISO)).toBe(NAIVE);
	});

	it("treats naive YYYY-MM-DD HH:MM:SS as UTC and returns it unchanged", () => {
		expect(normalizeAbsoluteTime(NAIVE)).toBe(NAIVE);
	});

	it("accepts the T-separated naive form", () => {
		expect(normalizeAbsoluteTime("2026-10-07T15:00:00")).toBe(NAIVE);
	});

	it("converts zoned offsets to UTC", () => {
		expect(normalizeAbsoluteTime("2026-10-07T15:00:00+05:30")).toBe("2026-10-07 09:30:00");
	});

	it("rejects garbage with a user-facing message", () => {
		expect(() => normalizeAbsoluteTime("not-a-date")).toThrow(/Invalid time filter/);
		expect(() => normalizeAbsoluteTime("")).toThrow(/Invalid time filter/);
		expect(() => normalizeAbsoluteTime("2026-13-45 99:00:00")).toThrow(/Invalid time filter/);
	});

	it("rejects undocumented date formats instead of guessing", () => {
		expect(() => normalizeAbsoluteTime("Oct 7 2026")).toThrow(/Invalid time filter/);
		expect(() => normalizeAbsoluteTime("2026-10-07")).toThrow(/Invalid time filter/);
		expect(() => normalizeAbsoluteTime("2026/10/07 15:00:00")).toThrow(/Invalid time filter/);
	});
});

describe("clampSinceMinutes", () => {
	it("keeps in-range values and adds no note", () => {
		expect(clampSinceMinutes(60)).toEqual({ minutes: 60 });
	});

	it("clamps below 1 and above 43200 with notes", () => {
		const low = clampSinceMinutes(0);
		expect(low.minutes).toBe(1);
		expect(low.note).toContain("clamped to 1");

		const high = clampSinceMinutes(50000);
		expect(high.minutes).toBe(43200);
		expect(high.note).toContain("43200");
	});
});

describe("timeWindowClause", () => {
	it("builds >= and <= clauses from absolute times", () => {
		const { clauses } = timeWindowClause({
			since: ISO,
			until: "2026-10-07 16:00:00"
		});
		expect(clauses).toEqual(["sys_created_on>=2026-10-07 15:00:00", "sys_created_on<=2026-10-07 16:00:00"]);
	});

	it("ignores since_minutes when since is given", () => {
		const { clauses, notes } = timeWindowClause({ since: ISO, since_minutes: 30, defaultMinutes: 60 });
		expect(clauses).toEqual(["sys_created_on>=2026-10-07 15:00:00"]);
		expect(notes).toEqual([]);
	});

	it("returns no clauses and no notes when nothing is given and there is no default", () => {
		expect(timeWindowClause({})).toEqual({ clauses: [], notes: [] });
	});

	it("rejects until at or before the start", () => {
		expect(() =>
			timeWindowClause({ since: "2026-10-07 16:00:00", until: "2026-10-07 15:00:00" })
		).toThrow(/Invalid time filter.*until/);
	});

	it("supports a custom field", () => {
		const { clauses } = timeWindowClause({ since: ISO, field: "next_action" });
		expect(clauses).toEqual(["next_action>=2026-10-07 15:00:00"]);
	});

	it("computes the now-based start as a UTC literal", () => {
		const { clauses } = timeWindowClause({ defaultMinutes: 60 });
		expect(clauses).toHaveLength(1);
		expect(clauses[0]).toMatch(/^sys_created_on>=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
	});

	it("does not apply the default window when only until is given", () => {
		const { clauses, notes } = timeWindowClause({
			until: "2026-10-07 16:00:00",
			defaultMinutes: 60
		});
		expect(clauses).toEqual(["sys_created_on<=2026-10-07 16:00:00"]);
		expect(notes).toEqual([]);
	});
});

describe("buildSystemLogsQuery", () => {
	it("composes time, level, source, message keyword, creator and the caller query last", () => {
		const { query, notes } = buildSystemLogsQuery({
			level: "error",
			source: "sn_aci",
			message_like: "transcript",
			created_by: "svc-account",
			query: "sys_class_name=syslog_app_scope"
		});
		expect(query).toContain("^level=2^");
		expect(query).toContain("source=sn_aci");
		expect(query).toContain("messageLIKEtranscript");
		expect(query).toContain("sys_created_by=svc-account");
		expect(query).toMatch(/^sys_created_on>=/);
		expect(query.endsWith("^sys_class_name=syslog_app_scope")).toBe(true);
		expect(notes).toEqual([]);
	});

	it("maps min_level to a threshold clause", () => {
		const { query } = buildSystemLogsQuery({ min_level: "error" });
		expect(query).toContain("level>=2");
		expect(query).not.toContain("level=2");
	});

	it("lets level win over min_level and notes it", () => {
		const { query, notes } = buildSystemLogsQuery({ level: "warn", min_level: "error" });
		expect(query).toContain("level=1");
		expect(query).not.toContain("level>=");
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("min_level=error");
	});

	it("rejects unknown level/min_level values at runtime", () => {
		expect(() => buildSystemLogsQuery({ level: "verbose" as never })).toThrow(/level/);
		expect(() => buildSystemLogsQuery({ min_level: "verbose" as never })).toThrow(/min_level/);
	});
});

describe("buildTransactionLogsQuery", () => {
	it("composes type, user, URL keyword and thresholds", () => {
		const { query } = buildTransactionLogsQuery({
			type: "rest",
			created_by: "admin",
			url_like: "/api/now/table",
			min_sql_time_ms: 1000,
			min_cpu_time_ms: 250
		});
		expect(query).toContain("type=rest");
		expect(query).toContain("sys_created_by=admin");
		expect(query).toContain("urlLIKE/api/now/table");
		expect(query).toContain("sql_time>1000");
		expect(query).toContain("cpu_time>250");
	});

	it("rejects negative thresholds", () => {
		expect(() => buildTransactionLogsQuery({ min_sql_time_ms: -1 })).toThrow(/min_sql_time_ms/);
		expect(() => buildTransactionLogsQuery({ min_cpu_time_ms: -5 })).toThrow(/min_cpu_time_ms/);
	});
});

describe("buildEccQueueQuery", () => {
	it("composes queue, state, agent and topic", () => {
		const { query } = buildEccQueueQuery({
			queue: "output",
			state: "error",
			agent: "mid.server.*",
			topic: "HeartbeatProbe"
		});
		expect(query).toContain("queue=output");
		expect(query).toContain("state=error");
		expect(query).toContain("agent=mid.server.*");
		expect(query).toContain("topic=HeartbeatProbe");
		expect(query).toMatch(/^sys_created_on>=/);
	});
});

describe("buildEmailLogQuery", () => {
	it("composes state, type and subject keyword", () => {
		const { query } = buildEmailLogQuery({
			state: "error",
			type: "send-ready",
			subject_like: "Restocking"
		});
		expect(query).toContain("state=error");
		expect(query).toContain("type=send-ready");
		expect(query).toContain("subjectLIKERestocking");
	});
});

describe("buildScheduledJobsQuery", () => {
	it("applies no time clause when no time input is given", () => {
		const { query, notes } = buildScheduledJobsQuery({});
		expect(query).toBe("");
		expect(notes).toEqual([]);
	});

	it("adds a sys_created_on window when since_minutes is given", () => {
		const { query } = buildScheduledJobsQuery({ since_minutes: 120 });
		expect(query).toMatch(/^sys_created_on>=/);
	});

	it("maps state names to codes", () => {
		const { query } = buildScheduledJobsQuery({ state: "running" });
		expect(query).toContain("state=1");
	});

	it("maps name keyword", () => {
		const { query } = buildScheduledJobsQuery({ name_like: "Currency" });
		expect(query).toContain("nameLIKECurrency");
	});

	it("builds the overdue clause from a client-computed now and notes the state override", () => {
		const { query, notes } = buildScheduledJobsQuery({ overdue: true, state: "running" });
		expect(query).toMatch(/^state=0\^next_action<\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
		expect(query).not.toContain("state=1");
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("overdue");
		expect(notes[0]).toContain("state=running");
	});

	it("rejects an unknown state value at runtime", () => {
		expect(() => buildScheduledJobsQuery({ state: "paused" as never })).toThrow(/state/);
	});
});

describe("typed filter validation", () => {
	it("rejects encoded-query separators in typed filter values", () => {
		expect(() => buildSystemLogsQuery({ source: "a^b" })).toThrow(/source/);
		expect(() => buildSystemLogsQuery({ message_like: "x=y" })).toThrow(/message_like/);
		expect(() => buildTransactionLogsQuery({ url_like: "a=b" })).toThrow(/url_like/);
		expect(() => buildEccQueueQuery({ agent: "mid=server" })).toThrow(/agent/);
		expect(() => buildEmailLogQuery({ subject_like: "a^b" })).toThrow(/subject_like/);
		expect(() => buildScheduledJobsQuery({ name_like: "a^b" })).toThrow(/name_like/);
	});

	it("still allows ordinary filter values", () => {
		expect(buildSystemLogsQuery({ source: "sn_aci" }).query).toContain("source=sn_aci");
		expect(buildEccQueueQuery({ agent: "mid.server.*" }).query).toContain("agent=mid.server.*");
	});

	it("leaves the raw query escape hatch untouched", () => {
		expect(buildSystemLogsQuery({ query: "a=b^c=d" }).query).toContain("a=b^c=d");
	});
});

describe("toFiniteNumber", () => {
	it("coerces numeric strings and numbers", () => {
		expect(toFiniteNumber("11758")).toBe(11758);
		expect(toFiniteNumber("0")).toBe(0);
		expect(toFiniteNumber(14)).toBe(14);
	});

	it("returns null for absent or empty values", () => {
		expect(toFiniteNumber(null)).toBeNull();
		expect(toFiniteNumber(undefined)).toBeNull();
		expect(toFiniteNumber("")).toBeNull();
		expect(toFiniteNumber("   ")).toBeNull();
	});

	it("passes non-numeric values through as strings", () => {
		expect(toFiniteNumber("n/a")).toBe("n/a");
		expect(toFiniteNumber("12ms")).toBe("12ms");
	});
});

describe("staleTriggerNote", () => {
	const NOW = new Date("2026-11-25T12:00:00Z");

	it("returns undefined when no ready job is stale", () => {
		expect(
			staleTriggerNote(
				[
					{ state: "ready", next_action: "2026-11-26 07:00:00" },
					{ state: "running", next_action: "2013-05-26 07:00:00" }
				],
				NOW
			)
		).toBeUndefined();
	});

	it("counts ready jobs whose next_action is far in the past", () => {
		const note = staleTriggerNote(
			[
				{ state: "ready", next_action: "2013-05-26 07:00:00" },
				{ state: "ready", next_action: "2026-11-20 07:00:00" },
				{ state: "stopped", next_action: "2013-05-26 07:00:00" }
			],
			NOW
		);
		expect(note).toContain("1 ready job(s)");
		expect(note).toContain("30 days");
		expect(note).toContain("name_like");
	});

	it("ignores malformed or missing next_action values", () => {
		expect(
			staleTriggerNote(
				[
					{ state: "ready", next_action: null },
					{ state: "ready", next_action: "not-a-date" }
				],
				NOW
			)
		).toBeUndefined();
	});
});
