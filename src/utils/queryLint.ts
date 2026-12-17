/**
 * Encoded-query linting.
 *
 * Encoded queries are not SQL: conditions are joined with `^`, OR with `^OR`,
 * ordering with `ORDERBY`/`ORDERBYDESC`, and a mistyped separator usually
 * returns an empty result rather than an error. These checks catch the
 * mistakes a caller can spot without any instance access.
 */

export interface QueryIssue {
	code: string;
	message: string;
	index?: number;
	/**
	 * Absent means error: the query almost certainly does not do what it
	 * says. "warning" flags something worth a second look that may be
	 * intentional; warnings never make a query invalid.
	 */
	severity?: "warning";
}

export interface QueryLintResult {
	valid: boolean;
	issues: QueryIssue[];
	suggestions: string[];
}

/**
 * Positions of a clause inside the original query, so an issue can point at
 * the character a caller needs to change.
 */
function clauseOffsets(query: string): number[] {
	const offsets: number[] = [];
	let cursor = 0;
	for (const clause of query.split("^")) {
		offsets.push(cursor);
		cursor += clause.length + 1;
	}
	return offsets;
}

export function validateQuery(query: string): QueryLintResult {
	const issues: QueryIssue[] = [];
	const suggestions = new Set<string>();
	const trimmed = query.trim();
	const offsets = clauseOffsets(query);

	// SQL-style condition joins.
	const sqlAnd = /\s+AND\s+/.exec(query);
	if (sqlAnd) {
		issues.push({
			code: "sql_and",
			message:
				'SQL-style " AND " is not an encoded-query operator; join conditions with "^".',
			index: sqlAnd.index
		});
		suggestions.add(`Replace " AND " with "^": ${query.replace(/\s+AND\s+/g, "^")}`);
	}

	const sqlOr = /\s+OR\s+/.exec(query);
	if (sqlOr) {
		issues.push({
			code: "sql_or",
			message:
				'SQL-style " OR " is not an encoded-query operator; join conditions with "^OR".',
			index: sqlOr.index
		});
		suggestions.add(`Replace " OR " with "^OR": ${query.replace(/\s+OR\s+/g, "^OR")}`);
	}

	// SQL-style ordering.
	const orderBy = /\bORDER\s+BY\b/i.exec(query);
	if (orderBy) {
		const corrected = query
			.replace(/\bORDER\s+BY\s+DESC\b\s*/gi, "ORDERBYDESC")
			.replace(/\bORDER\s+BY\b\s*/gi, "ORDERBY");
		issues.push({
			code: "sql_order_by",
			message: 'ORDER BY is not an encoded-query operator; use "ORDERBY" or "ORDERBYDESC".',
			index: orderBy.index
		});
		suggestions.add(`Replace "ORDER BY" with "ORDERBY": ${corrected}`);
	}

	// Dangling separators. Only the leading and trailing cases are reported:
	// an interior bare `^` may be intentional and cannot be told apart from
	// a mistyped `^OR`.
	if (trimmed.startsWith("^")) {
		issues.push({
			code: "leading_operator",
			message: 'The query starts with "^", which has no condition on its left.',
			index: 0
		});
		suggestions.add(`Remove the leading "^": ${trimmed.slice(1)}`);
	}

	if (trimmed.endsWith("^")) {
		issues.push({
			code: "trailing_operator",
			message: 'The query ends with "^", which has no condition on its right.',
			index: trimmed.length - 1
		});
		suggestions.add(`Remove the trailing "^": ${trimmed.slice(0, -1)}`);
	}

	// Parentheses inside a JavaScript clause.
	query.split("^").forEach((clause, position) => {
		if (!clause.includes("javascript:")) {
			return;
		}
		const open = (clause.match(/\(/g) ?? []).length;
		const close = (clause.match(/\)/g) ?? []).length;
		if (open !== close) {
			issues.push({
				code: "unbalanced_parentheses",
				message: `The javascript: clause has ${open} opening and ${close} closing parentheses.`,
				index: offsets[position]
			});
		}
	});

	// Whitespace that belongs to no condition.
	const paddedIndex = query
		.split("^")
		.findIndex((clause) => clause !== clause.trim() && clause.trim() !== "");
	if (paddedIndex !== -1) {
		const trimmedQuery = query
			.split("^")
			.map((clause) => clause.trim())
			.join("^");
		issues.push({
			code: "clause_whitespace",
			message:
				'Whitespace around "^"-separated clauses is taken literally; trim each clause.',
			index: offsets[paddedIndex]
		});
		suggestions.add(`Trim the query to: ${trimmedQuery}`);
	}

	lintConditions(query, issues, suggestions);

	return {
		valid: issues.every((issue) => issue.severity === "warning"),
		issues,
		suggestions: [...suggestions]
	};
}

/**
 * Encoded-query operators, longest first so "NOT LIKE" wins over "LIKE" and
 * "INSTANCEOF" over "IN". Used to split a condition into field/operator/value.
 */
const OPERATORS = [
	"GT_OR_EQUALS_FIELD",
	"LT_OR_EQUALS_FIELD",
	"DOES NOT CONTAIN",
	"EMPTYSTRING",
	"CHANGESFROM",
	"ISNOTEMPTY",
	"INSTANCEOF",
	"STARTSWITH",
	"RELATIVEGT",
	"RELATIVELT",
	"RELATIVEGE",
	"RELATIVELE",
	"RELATIVEEE",
	"VALCHANGES",
	"CHANGESTO",
	"NOT LIKE",
	"ENDSWITH",
	"CONTAINS",
	"DATEPART",
	"MORETHAN",
	"LESSTHAN",
	"GT_FIELD",
	"LT_FIELD",
	"ANYTHING",
	"ISEMPTY",
	"BETWEEN",
	"DYNAMIC",
	"NSAMEAS",
	"NOT IN",
	"SAMEAS",
	"NOTON",
	"LIKE",
	"ON",
	"IN",
	"!=",
	">=",
	"<=",
	"=",
	">",
	"<"
];

/** Clauses that are not field conditions (ordering, grouping, query markers). */
const NON_CONDITION =
	/^(ORDERBY|GROUPBY|TRENDBY|javascript:|RLQUERY|ENDRLQUERY|SUBQUERY|ENDSUBQUERY|IR_AND_OR_QUERY|123TEXTQUERY321|EQ$|GOTO)/;

/** A field name, optionally dot-walked: caller_id.manager.name */
const FIELD = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*/;

export interface QueryCondition {
	/** Field path as written, e.g. "caller_id.name". */
	field: string;
	/** Operator as written, or "" when none was recognised. */
	operator: string;
	value: string;
	/** Offset of the clause in the original query. */
	index: number;
	/** Which ^NQ branch (0-based) the condition belongs to. */
	branch: number;
}

/**
 * Split an encoded query into its field conditions.
 *
 * `^^` (an escaped caret inside a value) is kept inside the value. Clauses
 * that are not conditions (ORDERBY..., GROUPBY..., javascript:, query
 * markers) are skipped, as is anything that does not start with a
 * lower-case field name.
 */
export function parseConditions(query: string): QueryCondition[] {
	const conditions: QueryCondition[] = [];
	const parts: { text: string; index: number }[] = [];
	let start = 0;
	for (let i = 0; i < query.length; i++) {
		if (query[i] !== "^") continue;
		if (query[i + 1] === "^") {
			i++;
			continue;
		}
		parts.push({ text: query.slice(start, i), index: start });
		start = i + 1;
	}
	parts.push({ text: query.slice(start), index: start });

	let branch = 0;
	parts.forEach((part, position) => {
		let text = part.text.trim();
		if (position > 0 && text.startsWith("NQ")) {
			branch++;
			text = text.slice(2);
		} else if (position > 0 && /^OR[a-z_]/.test(text)) {
			text = text.slice(2);
		}
		if (!text || NON_CONDITION.test(text)) return;
		const field = FIELD.exec(text)?.[0];
		if (!field) return;
		const rest = text.slice(field.length);
		const operator = OPERATORS.find((op) => rest.startsWith(op)) ?? "";
		conditions.push({
			field,
			operator,
			value: rest.slice(operator.length),
			index: part.index,
			branch
		});
	});
	return conditions;
}

function lintConditions(query: string, issues: QueryIssue[], suggestions: Set<string>): void {
	// ORDERBY/ORDERBYDESC written after the field. The platform accepts it
	// without error and does not sort (verified on a live instance).
	const suffix = /(^|\^)([a-z_][a-z0-9_.]*)(ORDERBYDESC|ORDERBY)(?=\^|$)/.exec(query);
	if (suffix) {
		const [whole, lead, field, keyword] = suffix;
		issues.push({
			code: "orderby_suffix",
			message: `"${field}${keyword}" puts ${keyword} after the field. ServiceNow ignores it and does not sort; write "${keyword}${field}".`,
			index: suffix.index + lead.length
		});
		suggestions.add(
			`Move ${keyword} before the field: ${query.replace(whole, `${lead}${keyword}${field}`)}`
		);
	}

	const conditions = parseConditions(query);

	for (const condition of conditions) {
		// Encoded LIKE already means "contains"; a % is matched literally,
		// so LIKE%foo% finds nothing (verified on a live instance).
		if (
			(condition.operator === "LIKE" || condition.operator === "NOT LIKE") &&
			condition.value.includes("%") &&
			!condition.value.startsWith("javascript:")
		) {
			const bare = condition.value.replace(/%/g, "");
			issues.push({
				code: "like_wildcard",
				message: `Encoded-query ${condition.operator} already matches substrings; the "%" in "${condition.value}" is taken literally, so ${condition.operator === "LIKE" ? "the condition matches nothing" : "the exclusion removes nothing"}.`,
				index: condition.index
			});
			suggestions.add(
				`Drop the "%": ${query.replace(`${condition.field}${condition.operator}${condition.value}`, `${condition.field}${condition.operator}${bare}`)}`
			);
		}

		if (
			!condition.operator &&
			!(suffix && condition.index === suffix.index + suffix[1].length)
		) {
			issues.push({
				code: "unknown_operator",
				message: `"${condition.field}" is followed by an operator this checker does not recognise. ServiceNow silently drops conditions with an invalid operator, which returns unfiltered rows.`,
				index: condition.index,
				severity: "warning"
			});
		}
	}

	// ^NQ starts a new OR'd group. A condition written after the last ^NQ
	// filters only that group, a common mistake when a condition is appended
	// to an existing query (verified on a live instance).
	const branches = new Set(conditions.map((c) => c.branch));
	if (branches.size > 1) {
		issues.push({
			code: "nq_branch_scope",
			message:
				"This query has ^NQ groups. Each condition filters only its own group, so a condition appended at the end narrows only the last group. Repeat it in every group if it should apply to all.",
			index: query.indexOf("^NQ"),
			severity: "warning"
		});
	}
}
