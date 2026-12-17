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

	return {
		valid: issues.length === 0,
		issues,
		suggestions: [...suggestions]
	};
}
