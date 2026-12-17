/**
 * Shared pure logic for the debugging toolset: time-window normalization,
 * level/threshold mapping and per-tool encoded-query composition.
 *
 * No I/O, no imports of services or the registry — everything here is
 * unit-testable in isolation. Handlers hand the composed query to
 * `buildListParams` (which appends the ORDERBY clause); the undici layer
 * URL-encodes, so `^` is never escaped here.
 */

/** Upper bound for `since_minutes`: 30 days. */
export const MAX_SINCE_MINUTES = 43200;

/** Lower bound for `since_minutes`. */
export const MIN_SINCE_MINUTES = 1;

/**
 * Timestamp rules shared by every tool (from the debugging-toolset spec):
 * ServiceNow compares unzoned `YYYY-MM-DD HH:MM:SS` literals as UTC, so all
 * absolute times are normalized to that form on the client — `javascript:`
 * operators are never used (they are blocked in REST sysparm_query).
 */
const NAIVE_UTC = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/;

/** ISO 8601 date-time carrying an explicit zone (`Z` or `±HH:MM`). */
const ZONED_UTC = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

function formatUtc(date: Date): string {
	return date.toISOString().replace("T", " ").slice(0, 19);
}

/**
 * Normalize an absolute time filter value to unzoned UTC
 * `YYYY-MM-DD HH:MM:SS`.
 *
 * Accepts ISO 8601 with a zone (`2026-10-07T15:00:00Z`, `+05:30` offsets) and
 * naive `YYYY-MM-DD HH:MM:SS` / `YYYY-MM-DDTHH:MM:SS` (interpreted as UTC).
 * Throws an `Error` with a user-facing message on anything else — a bad time
 * filter is a tool error, never a guess.
 */
export function normalizeAbsoluteTime(value: string): string {
	const trimmed = typeof value === "string" ? value.trim() : "";
	const naive = NAIVE_UTC.exec(trimmed);
	if (naive) {
		const [, y, m, d, hh, mm, ss] = naive;
		const asUtc = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
		if (Number.isNaN(asUtc.getTime())) {
			throw new Error(
				`Invalid time filter: "${trimmed}" is not a real calendar time. Use ISO 8601 (e.g. 2026-10-07T15:00:00Z) or "YYYY-MM-DD HH:MM:SS" (UTC).`
			);
		}
		return formatUtc(asUtc);
	}

	// Only the documented zoned form is accepted beyond the naive form above;
	// `new Date()` would otherwise quietly accept "Oct 7 2026", date-only, etc.
	if (ZONED_UTC.test(trimmed)) {
		const parsed = new Date(trimmed.replace(" ", "T"));
		if (!Number.isNaN(parsed.getTime())) {
			return formatUtc(parsed);
		}
	}

	throw new Error(
		`Invalid time filter: "${trimmed}" is not a valid timestamp. Use ISO 8601 (e.g. 2026-10-07T15:00:00Z) or "YYYY-MM-DD HH:MM:SS" (UTC).`
	);
}

export interface TimeWindowInput {
	/** Window ending now, in minutes. Ignored when `since` is given. */
	since_minutes?: number;
	/** Absolute start, normalized by `normalizeAbsoluteTime`. */
	since?: string;
	/** Absolute end, normalized by `normalizeAbsoluteTime`. */
	until?: string;
	/** Default window (minutes) applied when neither `since_minutes` nor `since` is given; `undefined` = no time filter. */
	defaultMinutes?: number;
	/** Encoded-query field the window applies to. */
	field?: string;
}

export interface TimeWindowResult {
	/** Encoded-query clauses (`field>=...`, `field<=...`), possibly empty. */
	clauses: string[];
	/** Clamping notes to surface in the response envelope's meta. */
	notes: string[];
}

/**
 * Clamp a minutes value into `[MIN_SINCE_MINUTES, MAX_SINCE_MINUTES]`, adding a
 * note when clamping happened. Never throws.
 */
export function clampSinceMinutes(value: number): { minutes: number; note?: string } {
	const raw = Number(value);
	if (!Number.isFinite(raw)) {
		return {
			minutes: MAX_SINCE_MINUTES,
			note: `since_minutes ${String(value)} is not a number; using ${MAX_SINCE_MINUTES} (30 days).`
		};
	}
	const floored = Math.floor(raw);
	if (floored < MIN_SINCE_MINUTES) {
		return {
			minutes: MIN_SINCE_MINUTES,
			note: `since_minutes ${floored} clamped to ${MIN_SINCE_MINUTES}.`
		};
	}
	if (floored > MAX_SINCE_MINUTES) {
		return {
			minutes: MAX_SINCE_MINUTES,
			note: `since_minutes ${floored} clamped to ${MAX_SINCE_MINUTES} (30 days).`
		};
	}
	return { minutes: floored };
}

/**
 * Build the time-window clauses for a tool call.
 *
 * Precedence: absolute `since` > `since_minutes` > `defaultMinutes`. Absolute
 * times are normalized to UTC on the client; an `until` at or before the start
 * is rejected with an `Error` (a tool error, not a guess).
 */
export function timeWindowClause(input: TimeWindowInput): TimeWindowResult {
	const field = input.field ?? "sys_created_on";
	const notes: string[] = [];

	let start: string | undefined;
	if (typeof input.since === "string") {
		start = normalizeAbsoluteTime(input.since);
	} else if (input.since_minutes != null) {
		const { minutes, note } = clampSinceMinutes(input.since_minutes);
		if (note) notes.push(note);
		start = formatUtc(new Date(Date.now() - minutes * 60_000));
	} else if (input.defaultMinutes != null && input.until == null) {
		// `until`-only means an open-ended start: don't fabricate a default
		// look-back that could sit after the requested end.
		const { minutes, note } = clampSinceMinutes(input.defaultMinutes);
		if (note) notes.push(note);
		start = formatUtc(new Date(Date.now() - minutes * 60_000));
	}

	let end: string | undefined;
	if (typeof input.until === "string") {
		end = normalizeAbsoluteTime(input.until);
	}

	if (start && end && end <= start) {
		throw new Error(
			`Invalid time filter: \`until\` (${end} UTC) must be after the start (${start} UTC).`
		);
	}

	const clauses: string[] = [];
	if (start) clauses.push(`${field}>=${start}`);
	if (end) clauses.push(`${field}<=${end}`);
	return { clauses, notes };
}

/** Compose clauses into one encoded-query fragment, dropping empty parts. */
export function joinClauses(clauses: Array<string | undefined>): string {
	return clauses.filter((clause): clause is string => Boolean(clause && clause !== "")).join("^");
}

export interface ComposedQuery {
	/** Encoded-query fragment (no ORDERBY — `buildListParams` appends it). */
	query: string;
	/** Notes to surface in the response envelope's meta. */
	notes: string[];
}

interface SharedArgs {
	query?: string;
	since_minutes?: number;
	since?: string;
	until?: string;
}

/** Build the composed query shared by all tools: time, typed filters, escape hatch. */
function compose(
	time: TimeWindowResult,
	filters: Array<string | undefined>,
	args: SharedArgs,
	extraNotes: string[] = []
): ComposedQuery {
	return {
		query: joinClauses([...time.clauses, ...filters, args.query]),
		notes: [...time.notes, ...extraNotes]
	};
}

/* ------------------------------------------------------------------ */
/* get_system_logs (syslog)                                            */
/* ------------------------------------------------------------------ */

const SYSTEM_LOG_LEVELS: Record<string, number> = { info: 0, warn: 1, error: 2, fatal: 3 };

/** Map a severity name to its code, rejecting values outside the enum. */
function systemLogLevel(name: string, value: string): number {
	const code: number | undefined = SYSTEM_LOG_LEVELS[value];
	if (code === undefined) {
		throw new Error(`Invalid filter: \`${name}\` must be one of info, warn, error, fatal.`);
	}
	return code;
}

export interface SystemLogsQueryArgs extends SharedArgs {
	level?: "info" | "warn" | "error" | "fatal";
	min_level?: "info" | "warn" | "error" | "fatal";
	source?: string;
	message_like?: string;
	created_by?: string;
}

/**
 * Compose the syslog query: time window (default last 60 minutes), level or
 * `min_level` threshold (mutually exclusive — `level` wins), source, message
 * keyword, creator.
 */
export function buildSystemLogsQuery(args: SystemLogsQueryArgs): ComposedQuery {
	const notes: string[] = [];
	let levelClause: string | undefined;
	if (args.level != null) {
		levelClause = `level=${systemLogLevel("level", args.level)}`;
		if (args.min_level != null) {
			notes.push(
				`Both \`level\` and \`min_level\` were given; \`level\` wins and \`min_level=${args.min_level}\` is ignored.`
			);
		}
	} else if (args.min_level != null) {
		levelClause = `level>=${systemLogLevel("min_level", args.min_level)}`;
	}

	return compose(
		timeWindowClause({ ...args, defaultMinutes: 60 }),
		[
			levelClause,
			typedFilter("source", "source", args.source),
			typedFilter("message_like", "message", args.message_like, true),
			typedFilter("created_by", "sys_created_by", args.created_by)
		],
		args,
		notes
	);
}

/* ------------------------------------------------------------------ */
/* get_transaction_logs (syslog_transaction)                           */
/* ------------------------------------------------------------------ */

export interface TransactionLogsQueryArgs extends SharedArgs {
	type?: string;
	created_by?: string;
	url_like?: string;
	min_sql_time_ms?: number;
	min_cpu_time_ms?: number;
}

/** Validate a threshold filter (`>=0`); throws a user-facing error otherwise. */
function thresholdClause(
	name: string,
	value: number | undefined,
	field: string
): string | undefined {
	if (value == null) return undefined;
	const raw = Number(value);
	if (!Number.isFinite(raw) || raw < 0) {
		throw new Error(`Invalid filter: \`${name}\` must be a number >= 0.`);
	}
	return `${field}>${raw}`;
}

/**
 * Build a `field<op>value` clause after rejecting encoded-query separators.
 *
 * `^` joins clauses and `=` separates a field from its value in a ServiceNow
 * encoded query, so a typed filter value containing either would corrupt or
 * inject the query — that is a tool error. (The caller-supplied `query` escape
 * hatch is deliberately left as-is.) Returns undefined for absent/empty values.
 */
function typedFilter(
	name: string,
	field: string,
	value: string | undefined,
	like = false
): string | undefined {
	if (value == null || value === "") return undefined;
	if (value.includes("^") || value.includes("=")) {
		throw new Error(`Invalid filter: \`${name}\` must not contain "^" or "=".`);
	}
	return `${field}${like ? "LIKE" : "="}${value}`;
}

/** Compose the syslog_transaction query: time window (default 60 min), type, user, URL keyword, time thresholds. */
export function buildTransactionLogsQuery(args: TransactionLogsQueryArgs): ComposedQuery {
	return compose(
		timeWindowClause({ ...args, defaultMinutes: 60 }),
		[
			typedFilter("type", "type", args.type),
			typedFilter("created_by", "sys_created_by", args.created_by),
			typedFilter("url_like", "url", args.url_like, true),
			thresholdClause("min_sql_time_ms", args.min_sql_time_ms, "sql_time"),
			thresholdClause("min_cpu_time_ms", args.min_cpu_time_ms, "cpu_time")
		],
		args
	);
}

/* ------------------------------------------------------------------ */
/* get_ecc_queue (ecc_queue)                                           */
/* ------------------------------------------------------------------ */

export interface EccQueueQueryArgs extends SharedArgs {
	queue?: "input" | "output";
	state?: "ready" | "processing" | "processed" | "error";
	agent?: string;
	topic?: string;
}

/** Compose the ecc_queue query: time window (default 240 min), queue, state, agent, topic. */
export function buildEccQueueQuery(args: EccQueueQueryArgs): ComposedQuery {
	return compose(
		timeWindowClause({ ...args, defaultMinutes: 240 }),
		[
			typedFilter("queue", "queue", args.queue),
			typedFilter("state", "state", args.state),
			typedFilter("agent", "agent", args.agent),
			typedFilter("topic", "topic", args.topic)
		],
		args
	);
}

/* ------------------------------------------------------------------ */
/* get_email_log (sys_email)                                           */
/* ------------------------------------------------------------------ */

export interface EmailLogQueryArgs extends SharedArgs {
	state?: "ready" | "sent" | "error";
	type?: string;
	subject_like?: string;
}

/** Compose the sys_email query: time window (default 24 h), state, type, subject keyword. */
export function buildEmailLogQuery(args: EmailLogQueryArgs): ComposedQuery {
	return compose(
		timeWindowClause({ ...args, defaultMinutes: 1440 }),
		[
			typedFilter("state", "state", args.state),
			typedFilter("type", "type", args.type),
			typedFilter("subject_like", "subject", args.subject_like, true)
		],
		args
	);
}

/* ------------------------------------------------------------------ */
/* get_scheduled_jobs (sys_trigger)                                    */
/* ------------------------------------------------------------------ */

export interface ScheduledJobsQueryArgs extends SharedArgs {
	state?: "ready" | "running" | "stopped";
	name_like?: string;
	overdue?: boolean;
}

const TRIGGER_STATES: Record<string, string> = { ready: "0", running: "1", stopped: "2" };

/** Map a scheduler state name to its code, rejecting values outside the enum. */
function triggerState(value: string): string {
	const code: string | undefined = TRIGGER_STATES[value];
	if (code === undefined) {
		throw new Error("Invalid filter: `state` must be one of ready, running, stopped.");
	}
	return code;
}

/**
 * Compose the sys_trigger query: NO default time filter (a time clause is
 * added only when `since_minutes` or `since` is given), state, name keyword,
 * and an `overdue` client-computed filter (`state=0^next_action<now`) that
 * overrides `state` when combined.
 */
export function buildScheduledJobsQuery(args: ScheduledJobsQueryArgs): ComposedQuery {
	const time = timeWindowClause({ ...args });

	const notes: string[] = [...time.notes];
	let stateClause: string | undefined;
	if (args.overdue) {
		if (args.state != null) {
			notes.push(`\`overdue=true\` overrides the \`state=${args.state}\` filter.`);
		}
		stateClause = `state=0^next_action<${formatUtc(new Date())}`;
	} else if (args.state != null) {
		stateClause = `state=${triggerState(args.state)}`;
	}

	return compose(
		time,
		[stateClause, typedFilter("name_like", "name", args.name_like, true)],
		args,
		notes
	);
}

/* ------------------------------------------------------------------ */
/* Record shaping helpers                                              */
/* ------------------------------------------------------------------ */

/** Long-text guard appended to truncated values. */
export const TRUNCATION_SUFFIX = "…[truncated]";

/** Truncate `value` at `max` characters, appending a visible suffix when cut. */
export function truncateText(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	if (value.length <= max) return value;
	return `${value.slice(0, max)}${TRUNCATION_SUFFIX}`;
}

/**
 * Coerce a numeric value to a finite number.
 *
 * Absent/empty -> `null`. A finite number (native or numeric string) -> number.
 * A present-but-non-numeric value is passed through in its string form rather
 * than dropped, matching the design spec's `syslog_transaction` shaping rule
 * ("numeric strings coerced with `Number(...)` guarded by `Number.isFinite`,
 * else left as string").
 */
export function toFiniteNumber(value: unknown): number | string | null {
	if (value == null) return null;
	if (typeof value === "string" && value.trim() === "") return null;
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : String(value);
	}
	const parsed = Number(value);
	if (Number.isFinite(parsed)) return parsed;
	return typeof value === "string" ? value : String(value);
}

/** A ready job whose `next_action` is older than this may be a stale trigger. */
export const STALE_TRIGGER_DAYS = 30;

const STALE_TRIGGER_MS = STALE_TRIGGER_DAYS * 24 * 60 * 60 * 1000;
const UTC_LITERAL = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** Parse a ServiceNow unzoned `YYYY-MM-DD HH:MM:SS` literal as UTC. */
function parseUtcLiteral(value: unknown): Date | null {
	if (typeof value !== "string" || !UTC_LITERAL.test(value)) return null;
	const parsed = new Date(`${value.replace(" ", "T")}Z`);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Note the ambiguity between a genuinely overdue job and a stale/orphaned
 * trigger: a `ready` job whose `next_action` is far in the past cannot be told
 * apart from an active schedule that was never cleaned up. Returns a
 * `meta.notes` entry when any returned record looks stale, else undefined.
 */
export function staleTriggerNote(
	records: Array<Record<string, unknown>>,
	now: Date = new Date()
): string | undefined {
	let stale = 0;
	for (const record of records) {
		if (record.state !== "ready") continue;
		const next = parseUtcLiteral(record.next_action);
		if (next != null && now.getTime() - next.getTime() > STALE_TRIGGER_MS) stale++;
	}
	if (stale === 0) return undefined;
	return (
		`${stale} ready job(s) have next_action more than ${STALE_TRIGGER_DAYS} days in the past; ` +
		"they may be stale or orphaned triggers rather than active schedules. " +
		"Narrow with `name_like`, or order by `sys_created_on` descending."
	);
}

/* ------------------------------------------------------------------ */
/* Shared input-schema fragment                                        */
/* ------------------------------------------------------------------ */

/**
 * The parameters every debugging tool accepts, with identical semantics.
 * Per-tool defaults (`since_minutes`, `order_by`, `order_dir`) are applied by
 * the tool files, which override the nested `default` after spreading.
 */
export const sharedQueryParams = {
	limit: {
		type: "number",
		description:
			"Maximum number of records to return (default 20; values above 100 are clamped to 100 and reported in meta.notes)",
		default: 20
	},
	offset: {
		type: "number",
		description: "Number of records to skip for pagination (default 0)",
		default: 0
	},
	order_by: {
		type: "string",
		description: "Field to order results by (default depends on the tool)"
	},
	order_dir: {
		type: "string",
		description: "Order direction for order_by",
		enum: ["asc", "desc"]
	},
	query: {
		type: "string",
		description:
			"Raw ServiceNow encoded-query fragment appended after the tool's typed filters (escape hatch for anything they don't cover), e.g. 'messageLIKEtimeout'"
	},
	since_minutes: {
		type: "number",
		description:
			"Look-back window ending now, in minutes (1–43200; values are clamped with a note). Ignored when `since` is given."
	},
	since: {
		type: "string",
		description:
			"Absolute window start: ISO 8601 (2026-10-07T15:00:00Z) or 'YYYY-MM-DD HH:MM:SS' (UTC). Invalid values are rejected."
	},
	until: {
		type: "string",
		description: "Absolute window end, same rules as `since`. Must be after `since`."
	}
};
