import { FilterSyntaxError, parseExpr, walk, type Expr } from './expr';
import { evaluate, truthy, type EvalContext, type FilterFile } from './evaluate';

export type { Expr } from './expr';
export { parseDate, linkMatches, type EvalContext, type FilterFile } from './evaluate';

/** A Bases filter: `and`, `or` and `not` over expressions, as in a `.base` file's `filters:`. */
export type FilterAst = { and: FilterAst[] } | { or: FilterAst[] } | { not: FilterAst[] } | { expr: Expr; source: string };

export type FilterError = { error: string };
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

const FUNCTIONS = new Set(['today', 'now', 'date', 'if']);
const METHODS = new Set([
	'hasTag', 'inFolder', 'hasProperty', 'hasLink', 'contains', 'containsAny', 'containsAll', 'startsWith', 'endsWith',
	'isEmpty', 'lower', 'length'
]);

/**
 * Parses a filter. `source` is an expression string, or an object `{ and | or | not: [ … ] }` (what a `.base`
 * file's YAML becomes). Rules (`use: 'rule'`) may only look at the file's own facts: no `this`, no links to other
 * files and no dates relative to now, so a file's access can't change unless the file or the rule does.
 */
export function parseFilter(source: unknown, use: 'rule' | 'subscription'): Result<FilterAst, FilterError> {
	try {
		return { ok: true, value: build(source, use) };
	} catch (e) {
		return { ok: false, error: { error: e instanceof Error ? e.message : String(e) } };
	}
}

function build(source: unknown, use: 'rule' | 'subscription'): FilterAst {
	if (typeof source === 'string') {
		const expr = parseExpr(source);
		check(expr, use);
		return { expr, source };
	}
	if (source && typeof source === 'object' && !Array.isArray(source)) {
		const keys = Object.keys(source);
		if (keys.length !== 1 || !['and', 'or', 'not'].includes(keys[0])) throw new FilterSyntaxError('a group must be one of and, or, not');
		const list = (source as Record<string, unknown>)[keys[0]];
		if (!Array.isArray(list)) throw new FilterSyntaxError(`"${keys[0]}" must hold a list`);
		const items = list.map((x) => build(x, use));
		return keys[0] === 'and' ? { and: items } : keys[0] === 'or' ? { or: items } : { not: items };
	}
	throw new FilterSyntaxError('a filter is an expression or an and/or/not group');
}

function check(expr: Expr, use: 'rule' | 'subscription'): void {
	walk(expr, (e) => {
		if (e.k === 'call' && !FUNCTIONS.has(e.fn)) throw new FilterSyntaxError(`unknown function "${e.fn}"`);
		if (e.k === 'method' && !METHODS.has(e.name)) throw new FilterSyntaxError(`unknown method "${e.name}"`);
		if (e.k === 'name' && e.path[0] === 'formula') throw new FilterSyntaxError('formulas are not supported');
		if (use !== 'rule') return;
		if (e.k === 'name' && e.path[0] === 'this') throw new FilterSyntaxError('a sharing rule can only look at the file itself, not "this"');
		if (e.k === 'call' && (e.fn === 'today' || e.fn === 'now')) throw new FilterSyntaxError('a sharing rule cannot depend on the date');
		if (e.k === 'method' && e.name === 'hasLink') throw new FilterSyntaxError('a sharing rule cannot depend on links to other files');
	});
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

function run(ast: FilterAst, file: FilterFile, ctx: EvalContext): boolean {
	if ('and' in ast) return ast.and.every((x) => run(x, file, ctx));
	if ('or' in ast) return ast.or.some((x) => run(x, file, ctx));
	if ('not' in ast) return !ast.not.some((x) => run(x, file, ctx));
	return truthy(evaluate(ast.expr, file, ctx));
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
	let found = false;
	walk(ast.expr, (e) => {
		if (e.k === 'call' && (e.fn === 'today' || e.fn === 'now')) found = true;
	});
	return found;
}
