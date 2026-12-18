import { FilterSyntaxError, parseExpr, walk, type Expr } from './expr';
import { evaluate, FILE_FIELDS, FilterEvalError, truthy, type EvalContext, type FilterFile } from './evaluate';

export type { Expr } from './expr';
export { parseDate, linkMatches, FILE_FIELDS, type EvalContext, type FilterFile } from './evaluate';

/**
 * A Bases filter: `and`, `or` and `not` over expressions, as in a `.base` file's `filters:`. `skip` stands for a
 * part a lenient parse couldn't use (see `parseFilter`); a strict parse never makes one.
 */
export type FilterAst = { and: FilterAst[] } | { or: FilterAst[] } | { not: FilterAst[] } | { expr: Expr; source: string } | { skip: string };

export type FilterError = { error: string };
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

type Use = 'rule' | 'subscription';

const FUNCTIONS = new Set(['today', 'now', 'date', 'if']);
const METHODS = new Set([
	'hasTag', 'inFolder', 'hasProperty', 'hasLink', 'contains', 'containsAny', 'containsAll', 'startsWith', 'endsWith',
	'isEmpty', 'lower', 'length'
]);

/**
 * @description Parses a filter. `source` is an expression string, or an object `{ and | or | not: [ … ] }` (what a
 *   `.base` file's YAML becomes). Rules (`use: 'rule'`) may only look at the file's own facts: no `this`, no links
 *   to other files and no dates relative to now, so a file's access can't change unless the file or the rule does.
 *   A `file.…` field outside FILE_FIELDS is refused here, never left to fail while matching.
 *
 *   `lenient` (subscriptions that follow an Obsidian view): a part the server can't evaluate as Obsidian would
 *   becomes a `skip` node instead of refusing the filter: an expression that doesn't parse, uses `formula.…`,
 *   `this`, a bare `note`, an unknown function, method or file field, or reads a property path (`note.Born.year`,
 *   `tags.length`: fields of a value in Obsidian, a dotted property name here), and an and/or/not group that isn't
 *   one or is empty. Match a lenient filter with `matchesLenient`; `skippedLeaves` lists what was skipped.
 * @param source - an expression string, or an and/or/not object
 * @param use - 'rule' (sharing) or 'subscription'
 * @param options - `lenient`: skip instead of refusing, as above; ignored for rules, which stay strict
 * @returns the parsed filter, or why it can't be used (a lenient parse fails only on input too deep to walk)
 */
export function parseFilter(source: unknown, use: Use, options: { lenient?: boolean } = {}): Result<FilterAst, FilterError> {
	try {
		return { ok: true, value: build(source, use, use === 'subscription' && options.lenient === true) };
	} catch (e) {
		return { ok: false, error: { error: e instanceof Error ? e.message : String(e) } };
	}
}

/**
 * One node of a filter.
 * @throws FilterSyntaxError (strict) for anything that isn't a usable expression or and/or/not group
 */
function build(source: unknown, use: Use, lenient: boolean): FilterAst {
	if (typeof source === 'string') return lenient ? lenientLeaf(source, use) : strictLeaf(source, use);
	if (source && typeof source === 'object' && !Array.isArray(source)) {
		const keys = Object.keys(source);
		const list = (source as Record<string, unknown>)[keys[0]];
		const isGroup = keys.length === 1 && ['and', 'or', 'not'].includes(keys[0]);
		// An empty group too: Obsidian leaves it out when it joins a base's filter with a view's, where the
		// server would read an empty `or` as false and answer nothing.
		if (lenient && (!isGroup || !Array.isArray(list) || list.length === 0)) return { skip: JSON.stringify(source) };
		if (!isGroup) throw new FilterSyntaxError('a group must be one of and, or, not');
		if (!Array.isArray(list)) throw new FilterSyntaxError(`"${keys[0]}" must hold a list`);
		const items = list.map((x) => build(x, use, lenient));
		return keys[0] === 'and' ? { and: items } : keys[0] === 'or' ? { or: items } : { not: items };
	}
	if (lenient) return { skip: JSON.stringify(source) ?? String(source) };
	throw new FilterSyntaxError('a filter is an expression or an and/or/not group');
}

/**
 * An expression leaf, parsed and checked.
 * @throws FilterSyntaxError when it doesn't parse or uses what `use` may not
 */
function strictLeaf(source: string, use: Use): FilterAst {
	const expr = parseExpr(source);
	check(expr, use);
	return { expr, source };
}

/** An expression leaf of a lenient filter: parsed and checked as strictly, else skipped (see parseFilter). */
function lenientLeaf(source: string, use: Use): FilterAst {
	try {
		const leaf = strictLeaf(source, use);
		return 'expr' in leaf && readsAsObsidian(leaf.expr) ? leaf : { skip: source };
	} catch (e) {
		// Only the parser's and checker's own refusals mean "skip this leaf"; anything else (a stack overflow on
		// absurd nesting) refuses the whole filter in parseFilter.
		if (e instanceof FilterSyntaxError) return { skip: source };
		throw e;
	}
}

/**
 * Whether the server reads every name in an expression as Obsidian does: no `this` (subscriptions have no file
 * they're about), no bare `note`, and no path past a property or file field (`note.Born.year`, `tags.length`,
 * `file.name.length`, which Obsidian reads as fields of the value and the server as one dotted property name).
 */
function readsAsObsidian(expr: Expr): boolean {
	let ok = true;
	walk(expr, (e) => {
		if (e.k !== 'name') return;
		const [head, ...rest] = e.path;
		if (head === 'this') ok = false;
		// A bare `note` is the note's properties in Obsidian, and nothing here.
		else if (head === 'note' && rest.length === 0) ok = false;
		else if (head === 'file' && rest.length > 1) ok = false;
		else if (head === 'note' && rest.length > 1) ok = false;
		else if (head !== 'file' && head !== 'note' && rest.length > 0) ok = false;
	});
	return ok;
}

/**
 * The `file.…` field a name reads (`file.name`, `this.file.Name` → `name`), or null when it reads none. In lower
 * case: Obsidian reads a file's fields in any letter case, and so does the evaluator.
 */
function fileFieldOf(path: readonly string[]): string | null {
	if (path[0] === 'file') return path[1]?.toLowerCase() ?? null;
	if (path[0] === 'this' && path[1] === 'file') return path[2]?.toLowerCase() ?? null;
	return null;
}

/**
 * Refuses what a filter for `use` may not use.
 * @throws FilterSyntaxError naming the first thing refused
 */
function check(expr: Expr, use: Use): void {
	walk(expr, (e) => {
		if (e.k === 'call' && !FUNCTIONS.has(e.fn)) throw new FilterSyntaxError(`unknown function "${e.fn}"`);
		if (e.k === 'method' && !METHODS.has(e.name)) throw new FilterSyntaxError(`unknown method "${e.name}"`);
		if (e.k === 'name' && e.path[0] === 'formula') throw new FilterSyntaxError('formulas are not supported');
		const field = e.k === 'name' ? fileFieldOf(e.path) : null;
		if (field !== null && !FILE_FIELDS.has(field)) throw new FilterSyntaxError(`unknown file field "file.${field}"`);
		if (use !== 'rule') return;
		if (e.k === 'name' && e.path[0] === 'this') throw new FilterSyntaxError('a sharing rule can only look at the file itself, not "this"');
		if (e.k === 'call' && (e.fn === 'today' || e.fn === 'now')) throw new FilterSyntaxError('a sharing rule cannot depend on the date');
		if (e.k === 'method' && e.name === 'hasLink') throw new FilterSyntaxError('a sharing rule cannot depend on links to other files');
	});
}

/** The sources of a lenient filter's skipped parts, in order, each once. */
export function skippedLeaves(ast: FilterAst): string[] {
	const out = new Set<string>();
	const visit = (node: FilterAst): void => {
		if ('skip' in node) out.add(node.skip);
		else if ('and' in node) node.and.forEach(visit);
		else if ('or' in node) node.or.forEach(visit);
		else if ('not' in node) node.not.forEach(visit);
	};
	visit(ast);
	return [...out];
}

/** Whether a file matches. Anything that can't be worked out counts as no match; callers that must fail closed check `matchesOrError`. */
export function matches(ast: FilterAst, file: FilterFile, ctx: EvalContext = {}): boolean {
	const r = matchesOrError(ast, file, ctx);
	return r.ok && r.value;
}

export function matchesOrError(ast: FilterAst, file: FilterFile, ctx: EvalContext = {}): Result<boolean, FilterError> {
	try {
		return { ok: true, value: run(ast, file, ctx) };
	} catch (e) {
		return { ok: false, error: { error: e instanceof Error ? e.message : String(e) } };
	}
}

/**
 * Strict matching.
 * @throws an evaluation error, or a FilterEvalError for a skipped part (a lenient filter has no strict answer)
 */
function run(ast: FilterAst, file: FilterFile, ctx: EvalContext): boolean {
	if ('and' in ast) return ast.and.every((x) => run(x, file, ctx));
	if ('or' in ast) return ast.or.some((x) => run(x, file, ctx));
	if ('not' in ast) return !ast.not.some((x) => run(x, file, ctx));
	if ('skip' in ast) throw new FilterEvalError(`skipped: ${ast.skip}`);
	return truthy(evaluate(ast.expr, file, ctx));
}

/**
 * @description Matches a lenient filter (see parseFilter) with `obsidian` on (EvalContext): every leaf is either
 *   answered by Obsidian 1.15.1's own rules (evaluate.ts, "Reading as Obsidian does"), or throws for this file,
 *   which includes every case the evaluator isn't sure of. A skipped part, and a leaf that throws, count as true
 *   where an even number of `not`s surround them and false where an odd number do. and/or only grow with their
 *   parts and `not` flips, so the answer holds every file Obsidian would show, and maybe more.
 *   → GOTCHA: "true under and/or, false under not" is the one-level case; `not` inside `not` is true again,
 *     else `{not: [{not: [x]}]}` would drop files Obsidian shows.
 *   → NOTE: the rules were read from Obsidian 1.15.1's code, and a later Obsidian may change them. Where the
 *     server knows its reading of a note differs from Obsidian's (frontmatter tags, an extension's case), it
 *     answers as Obsidian or skips; a difference it doesn't know of can still drop a file Obsidian shows.
 *   → GOTCHA: a note whose facts the server could not read at all (its frontmatter parser refuses some YAML
 *     Obsidian reads, such as a nested map) is left out of every subscription, lenient ones too, and is not
 *     listed in `skipped`.
 * @param ctx - as for `matches`; `obsidian` is set here
 * @returns whether the file matches, and the sources of the leaves that threw for it (each counted as above)
 */
export function matchesLenient(ast: FilterAst, file: FilterFile, ctx: EvalContext = {}): { value: boolean; thrown: string[] } {
	const thrown: string[] = [];
	const value = runLenient(ast, file, { ...ctx, obsidian: true }, false, thrown);
	return { value, thrown };
}

/** One node of `matchesLenient`. `negated`: an odd number of `not`s surround it. Appends throwing leaves to `thrown`. */
function runLenient(ast: FilterAst, file: FilterFile, ctx: EvalContext, negated: boolean, thrown: string[]): boolean {
	if ('and' in ast) return ast.and.every((x) => runLenient(x, file, ctx, negated, thrown));
	if ('or' in ast) return ast.or.some((x) => runLenient(x, file, ctx, negated, thrown));
	if ('not' in ast) return !ast.not.some((x) => runLenient(x, file, ctx, !negated, thrown));
	if ('skip' in ast) return !negated;
	try {
		return truthy(evaluate(ast.expr, file, ctx));
	} catch {
		// RECOVER: a leaf that can't be worked out for this file is "unknown", counted the side that keeps the
		// answer a superset; the caller reports its source (`thrown`), as strict matching's caller does a no-match.
		// Any error, as `matchesOrError` takes any: data the evaluator didn't foresee must not fail a whole answer.
		thrown.push(ast.source);
		return !negated;
	}
}

/** How a change moves a file in or out of a filter's results. */
export function matchChange(
	ast: FilterAst,
	before: FilterFile | null,
	after: FilterFile | null,
	ctx: EvalContext = {}
): 'added' | 'changed' | 'removed' | 'none' {
	const was = !!before && matches(ast, before, ctx);
	const is = !!after && matches(ast, after, ctx);
	if (was && is) return 'changed';
	if (is) return 'added';
	if (was) return 'removed';
	return 'none';
}

/** Whether results can change with the date alone (`today()`, `now()`), so they need re-checking at midnight. */
export function dependsOnTime(ast: FilterAst): boolean {
	if ('and' in ast) return ast.and.some(dependsOnTime);
	if ('or' in ast) return ast.or.some(dependsOnTime);
	if ('not' in ast) return ast.not.some(dependsOnTime);
	if ('skip' in ast) return false;
	let found = false;
	walk(ast.expr, (e) => {
		if (e.k === 'call' && (e.fn === 'today' || e.fn === 'now')) found = true;
	});
	return found;
}
