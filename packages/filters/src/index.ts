import { FilterSyntaxError, NestedTooDeep, parseExpr, walk, type Expr } from './expr';
import { evaluate, FILE_FIELDS, FilterEvalError, truthy, type EvalContext, type FilterFile } from './evaluate';
import { parseBases, walkBases, type BasesExpr } from './bases/parse';
import { Entry, Evaluation, evaluateBases } from './bases/evaluate';
import { BasesError } from './bases/values';
import { plain, PLAIN_MAX, type Plain } from './bases/plain';
import { metered, WorkBudget } from './bases/work';
import { PatternRoom } from './pattern-limits';
import { tooLarge } from './nesting';

export { walk, type Expr } from './expr';
export type { BasesExpr } from './bases/parse';
export type { FilterVault } from './bases/links';
export { WorkBudget, type Meter } from './bases/work';
export type { Plain } from './bases/plain';
export { parseDate, linkMatches, FILE_FIELDS, type EvalContext, type FilterFile } from './evaluate';
export { ofNewFiles, type MaySay, type Place } from './new-file';
export { patternTooLarge } from './pattern-limits';

/**
 * A Bases filter: `and`, `or` and `not` over expressions, as in a `.base` file's `filters:`. A strict leaf is an
 * `expr` (Oxidian's grammar); a lenient one is `bases` (Obsidian's whole grammar), or `skip` for a part a lenient
 * parse couldn't use (see `parseFilter`). A strict parse makes neither of those.
 */
export type FilterAst =
	| { and: FilterAst[] }
	| { or: FilterAst[] }
	| { not: FilterAst[] }
	| { expr: Expr; source: string }
	| { bases: BasesExpr; source: string }
	| { skip: string };

/** Why a filter can't be used, in words. `tooLarge`: it's more than is read (nesting.ts), whatever is in it. */
export type FilterError = { error: string; tooLarge?: true };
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
 *   `lenient` (subscriptions that follow an Obsidian view): each leaf is parsed in Obsidian 1.15.1's whole Bases
 *   grammar (bases/parse.ts) and evaluated as Obsidian does (`matchesLenient`). A leaf this grammar doesn't read,
 *   an and/or/not group that isn't one or is empty, and a `not` of a lone `not` of several parts (which Obsidian
 *   may read as `and`) become a `skip` node instead of refusing the filter; `skippedLeaves` lists them. So does a leaf whose
 *   regular expressions are more than one filter may have (pattern-limits.ts).
 * @param source - an expression string, or an and/or/not object
 * @param use - 'rule' (sharing) or 'subscription'
 * @param options - `lenient`: skip instead of refusing, as above; ignored for rules, which stay strict
 * @returns the parsed filter, or why it can't be used (a lenient parse fails only on one that is too large: nesting.ts)
 */
export function parseFilter(source: unknown, use: Use, options: { lenient?: boolean } = {}): Result<FilterAst, FilterError> {
	// Said before anything goes down it: what reads, lists and matches the parsed filter goes as deep as it does.
	const over = tooLarge(source);
	if (over) return { ok: false, error: { error: over, tooLarge: true } };
	try {
		return { ok: true, value: build(source, use, use === 'subscription' && options.lenient === true ? { room: new PatternRoom(), shapes: new Map() } : null) };
	} catch (e) {
		if (e instanceof NestedTooDeep) return { ok: false, error: { error: e.message, tooLarge: true } };
		return { ok: false, error: { error: e instanceof Error ? e.message : String(e) } };
	}
}

/** What a lenient parse keeps on its way: how much its regular expressions may still take, and each group's shape once told. */
interface Lenient {
	room: PatternRoom;
	shapes: Map<object, Shape>;
}

/**
 * One node of a filter.
 * @param lenient - null for a strict parse
 * @throws FilterSyntaxError (strict) for anything that isn't a usable expression or and/or/not group
 */
function build(source: unknown, use: Use, lenient: Lenient | null): FilterAst {
	if (typeof source === 'string') return lenient ? lenientLeaf(source, lenient.room) : strictLeaf(source, use);
	if (source && typeof source === 'object' && !Array.isArray(source)) {
		const keys = Object.keys(source);
		const list = (source as Record<string, unknown>)[keys[0]];
		const isGroup = keys.length === 1 && ['and', 'or', 'not'].includes(keys[0]);
		// An empty group too: Obsidian leaves it out when it joins a base's filter with a view's, where the
		// server would read an empty `or` as false and answer nothing.
		if (lenient && (!isGroup || !Array.isArray(list) || list.length === 0)) return { skip: JSON.stringify(source) };
		// Joining them, Obsidian also tidies the groups (obsidianShape) and so rewrites `not` of a lone `not` of
		// several parts as `and` of them: not what `not` means (that's `or`). Whether it joined, the server can't
		// tell, so it can't tell which is read.
		if (lenient && keys[0] === 'not' && Array.isArray(list) && readAsAnd(list, lenient.shapes)) return { skip: JSON.stringify(source) };
		if (!isGroup) throw new FilterSyntaxError('a group must be one of and, or, not');
		if (!Array.isArray(list)) throw new FilterSyntaxError(`"${keys[0]}" must hold a list`);
		const items = list.map((x) => build(x, use, lenient));
		return keys[0] === 'and' ? { and: items } : keys[0] === 'or' ? { or: items } : { not: items };
	}
	if (lenient) return { skip: JSON.stringify(source) ?? String(source) };
	throw new FilterSyntaxError('a filter is an expression or an and/or/not group');
}

/** A filter node as Obsidian 1.15.1 tidies it when it joins a base's filter with a view's (`obsidianShape`). */
interface Shape {
	kind: 'leaf' | 'and' | 'or' | 'not' | 'empty';
	/** Its parts once tidied (a leaf: 1). */
	size: number;
	/** A `not` of one part: that part's shape, which a `not` around it becomes. */
	only?: Shape;
}
const EMPTY_SHAPE: Shape = { kind: 'empty', size: 0 };
const LEAF_SHAPE: Shape = { kind: 'leaf', size: 1 };

/**
 * What a filter node becomes in Obsidian's tidying (its filters' optimize()): empty groups go; an `and` or `or`
 * of one part is that part, and takes in the parts of the same kind of group inside it; a `not` of one part
 * that is a `not` becomes an `and` of that one's parts.
 * @param known - the shapes told so far, by group: a group inside many others is gone through once
 */
function obsidianShape(node: unknown, known: Map<object, Shape>): Shape {
	if (!node || typeof node !== 'object' || Array.isArray(node)) return LEAF_SHAPE;
	let shape = known.get(node);
	if (!shape) known.set(node, (shape = shapeOf(node, known)));
	return shape;
}

/** `obsidianShape` of an object, worked out. */
function shapeOf(node: object, known: Map<object, Shape>): Shape {
	const keys = Object.keys(node);
	const list = (node as Record<string, unknown>)[keys[0]];
	if (keys.length !== 1 || !['and', 'or', 'not'].includes(keys[0]) || !Array.isArray(list)) return LEAF_SHAPE;
	const parts = list.map((part) => obsidianShape(part, known)).filter((s) => s.kind !== 'empty');
	if (!parts.length) return EMPTY_SHAPE;
	if (keys[0] === 'not') {
		if (parts.length === 1 && parts[0].kind === 'not') return parts[0].only ?? { kind: 'and', size: parts[0].size };
		return { kind: 'not', size: parts.length, only: parts.length === 1 ? parts[0] : undefined };
	}
	if (parts.length === 1) return parts[0];
	const kind = keys[0] as 'and' | 'or';
	return { kind, size: parts.reduce((n, s) => n + (s.kind === kind ? s.size : 1), 0) };
}

/** Whether Obsidian's tidying reads a `not` group with these parts as an `and` of several (see `build`). */
function readAsAnd(parts: unknown[], known: Map<object, Shape>): boolean {
	const shapes = parts.map((part) => obsidianShape(part, known)).filter((s) => s.kind !== 'empty');
	return shapes.length === 1 && shapes[0].kind === 'not' && shapes[0].size > 1;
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

/** An expression leaf of a lenient filter: parsed in Obsidian's grammar, else skipped (see parseFilter). */
function lenientLeaf(source: string, room: PatternRoom): FilterAst {
	try {
		return { bases: parseBases(source, room), source };
	} catch (e) {
		// Only the parser's own refusals mean "skip this leaf"; anything else is a fault of ours, and refuses the
		// whole filter in parseFilter.
		if (e instanceof FilterSyntaxError) return { skip: source };
		throw e;
	}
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
 * Refuses what a strict filter for `use` may not use.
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
export const skippedLeaves = (ast: FilterAst): string[] => sourcesOf(ast, (node) => ('skip' in node ? node.skip : null));

/** What `source` says of a filter's leaves, in order, each once; null says nothing of one. */
function sourcesOf(ast: FilterAst, source: (leaf: FilterAst) => string | null): string[] {
	const out = new Set<string>();
	const visit = (node: FilterAst): void => {
		if ('and' in node) return node.and.forEach(visit);
		if ('or' in node) return node.or.forEach(visit);
		if ('not' in node) return node.not.forEach(visit);
		const said = source(node);
		if (said !== null) out.add(said);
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
 * @throws an evaluation error, or a FilterEvalError for a lenient part (a lenient filter has no strict answer)
 */
function run(ast: FilterAst, file: FilterFile, ctx: EvalContext): boolean {
	if ('and' in ast) return ast.and.every((x) => run(x, file, ctx));
	if ('or' in ast) return ast.or.some((x) => run(x, file, ctx));
	if ('not' in ast) return !ast.not.some((x) => run(x, file, ctx));
	if ('skip' in ast) throw new FilterEvalError(`skipped: ${ast.skip}`);
	if ('bases' in ast) throw new FilterEvalError(`a lenient leaf has no strict answer: ${ast.source}`);
	return truthy(evaluate(ast.expr, file, ctx));
}

/*
	──────────────────────────────
	    Matching as Obsidian does
	──────────────────────────────
	Each node's answer is the SET of answers Obsidian could give for the file: true, false, or "throws" (an error
	while working out the filter, after which Obsidian leaves the file out of the view). A leaf the server answers
	is one of them; a skipped leaf, or one the server is unsure of, is all three. and/or/not stop early as
	Obsidian's do, so a later part's answers count only where the earlier parts let Obsidian reach it.

	→ KEY: the file is in the answer when "true" is among the root's answers: never fewer files than Obsidian
	  shows, and exactly its files where nothing was unsure.
	→ KEY (security): each match may do at most FILE_WORK units of work (bases/work.ts), and a batch's matches
	  together what the caller's `work` allows; a leaf past either is unsure. One that is unsure has cost more than
	  what it did (an error is thrown and caught): UNSURE_WORK on top. And once nothing is left, no leaf is tried.
*/

/**
 * The work one file's match may do (bases/work.ts): hundreds of times what a calendar view's filter needs, and
 * at most some tens of milliseconds (measured on a busy laptop: about a microsecond a unit at worst).
 */
export const FILE_WORK = 50_000;

/** What a leaf that turned out to be unsure costs on top (measured: some microseconds). */
const UNSURE_WORK = 4;

/** Answers a node may have: true, false, or "throws". */
const TRUE = 1;
const FALSE = 2;
const THROWS = 4;
const ANY = TRUE | FALSE | THROWS;

/**
 * @description Matches a lenient filter (see parseFilter) as Obsidian 1.15.1 does (bases/, and the section
 *   above): every leaf is either answered by Obsidian's own rules, or unknown for this file (it uses something
 *   the server can't be sure it reads as Obsidian does), and an unknown or skipped part is counted every way it
 *   could go. The answer holds every file Obsidian would show, and only those where nothing was unknown.
 *   → NOTE: the rules were read from Obsidian 1.15.1's code, and a later Obsidian may change them. Where the
 *     server knows its reading of a note differs from Obsidian's (some links: bases/note-facts.ts), it answers
 *     what can't differ or is unsure; a difference it doesn't know of can still drop a file Obsidian shows.
 *   → NOTE: a note whose facts the caller can't trust (`file.unread`: the server couldn't read them, or an older
 *     reader did) is matched by its path alone: every leaf reading its properties, tags or links is unsure. The
 *     server reads no facts from a note whose frontmatter is too large to read, nor, mostly, from one with a link
 *     or tag longer than its reader holds (@oxidian/metadata: FM_SIZE_MAX, its nesting and anchors, LIMIT).
 * @param ctx - as for `matches`, with what lenient leaves read: `vault`, `formulas`, `this` (the base), `offsetAt`,
 *   and `work` (a batch's shared budget)
 * @returns whether the file matches, and the sources of the leaves that were unknown for it (each once per call; the very same
 *   list for every file once `work` is spent)
 */
export function matchesLenient(ast: FilterAst, file: FilterFile, ctx: EvalContext = {}): { value: boolean; thrown: readonly string[] } {
	// Nothing may be worked out any more: every leaf is unknown, and so the file is in.
	if (ctx.work?.spent) return { value: true, thrown: allLeaves(ast) };
	const zoneOffset = ctx.zoneOffset ?? 0;
	const evaluation = new Evaluation({
		now: ctx.now ?? Date.now(),
		offsetAt: ctx.offsetAt ?? (() => zoneOffset),
		vault: ctx.vault ?? null,
		formulas: ctx.formulas ?? null,
		thisFile: ctx.this ?? null
	});
	const work = new WorkBudget(FILE_WORK, ctx.work ?? null);
	const thrown = new Set<string>();
	const value = metered(work, () => (answers(ast, { entry: new Entry(file, evaluation), evaluation, work, thrown }) & TRUE) !== 0);
	return { value, thrown: [...thrown] };
}

/** By filter: the sources of all its leaves (`allLeaves`). */
const LEAVES = new WeakMap<FilterAst, readonly string[]>();

/** The sources of a lenient filter's leaves that aren't skipped, in order, each once: gone through once for each filter. */
function allLeaves(ast: FilterAst): readonly string[] {
	let leaves = LEAVES.get(ast);
	if (!leaves) LEAVES.set(ast, (leaves = sourcesOf(ast, (node) => ('bases' in node ? node.source : null))));
	return leaves;
}

/**
 * @description The values of a base's formulas for one file, as Obsidian 1.15.1 works them out (as `formula.X`
 *   reads them in a lenient filter), written as plain JSON (bases/plain.ts) for a subscription's answer.
 * @param names - formula names, without `formula.` (any letter case, as a filter reads them)
 * @param ctx - as for `matchesLenient`: `formulas` and `this` from the base, `vault`, `offsetAt`, `work`
 * @returns each name's value: null where the base has no such formula, and null for those listed in `unsure`,
 *   whose value the server can't give as Obsidian would (it isn't sure of it, it isn't plain JSON, Obsidian fails
 *   on it, or the values together would pass PLAIN_MAX characters of JSON)
 */
export function formulaValues(names: readonly string[], file: FilterFile, ctx: EvalContext = {}): { values: Record<string, Plain>; unsure: string[] } {
	const zoneOffset = ctx.zoneOffset ?? 0;
	const evaluation = new Evaluation({
		now: ctx.now ?? Date.now(),
		offsetAt: ctx.offsetAt ?? (() => zoneOffset),
		vault: ctx.vault ?? null,
		formulas: ctx.formulas ?? null,
		thisFile: ctx.this ?? null
	});
	// No prototype: a name is the reader's, and `__proto__` must be a name like any other.
	const values: Record<string, Plain> = Object.create(null);
	const unsure: string[] = [];
	const room = { left: PLAIN_MAX };
	metered(new WorkBudget(FILE_WORK, ctx.work ?? null), () => {
		const entry = new Entry(file, evaluation);
		for (const name of names) {
			const left = room.left;
			try {
				const value = entry.formula(name);
				values[name] = value === null ? null : plain(value, room);
			} catch {
				// RECOVER as a filter leaf does (`answers`): a value the server can't give is null, and named in
				// `unsure`. Any error, as there: data the evaluator didn't foresee must not fail a whole answer.
				// What it had written isn't sent, so the others may use that room.
				values[name] = null;
				unsure.push(name);
				room.left = left;
			}
		}
	});
	return { values, unsure };
}

/** One file being matched: what its leaves are worked out with, and the sources of those that turned out to be unknown. */
interface Asked {
	entry: Entry;
	evaluation: Evaluation;
	work: WorkBudget;
	thrown: Set<string>;
}

/** One node's possible answers (see the section above); adds the sources of unknown leaves to `thrown`. */
function answers(ast: FilterAst, asked: Asked): number {
	const each = (items: FilterAst[]) => items.map((x) => () => answers(x, asked));
	if ('and' in ast) return conjunction(each(ast.and));
	if ('or' in ast) return disjunction(each(ast.or));
	if ('not' in ast) {
		const inner = disjunction(each(ast.not));
		return (inner & THROWS) | (inner & TRUE ? FALSE : 0) | (inner & FALSE ? TRUE : 0);
	}
	if ('skip' in ast) return ANY;
	if ('expr' in ast) throw new FilterEvalError('a strict leaf in a lenient filter');
	const { entry, evaluation, work, thrown } = asked;
	if (work.spent) {
		thrown.add(ast.source);
		return ANY;
	}
	try {
		return evaluateBases(ast.bases, entry, evaluation).isTruthy() ? TRUE : FALSE;
	} catch (e) {
		if (e instanceof BasesError) return THROWS;
		// RECOVER: a leaf that can't be worked out for this file is "unknown", counted every way; the caller
		// reports its source (`thrown`), as strict matching's caller does a no-match. Any error, as
		// `matchesOrError` takes any: data the evaluator didn't foresee must not fail a whole answer.
		thrown.add(ast.source);
		work.take(UNSURE_WORK);
		return ANY;
	}
}

/** `and`: parts in order, stopping at the first false or throw; a part is reached only if those before can be true. */
function conjunction(parts: (() => number)[]): number {
	let out = 0;
	for (const part of parts) {
		const a = part();
		out |= a & (FALSE | THROWS);
		if (!(a & TRUE)) return out;
	}
	return out | TRUE;
}

/** `or`: parts in order, stopping at the first true or throw; a part is reached only if those before can be false. */
function disjunction(parts: (() => number)[]): number {
	let out = 0;
	for (const part of parts) {
		const a = part();
		out |= a & (TRUE | THROWS);
		if (!(a & FALSE)) return out;
	}
	return out | FALSE;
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

/**
 * Whether results can change with the date alone, so they need re-checking at midnight: `today()` or `now()`
 * (any letter case in a lenient leaf), or, in a lenient leaf, any formula (which may read the date).
 */
export function dependsOnTime(ast: FilterAst): boolean {
	if ('and' in ast) return ast.and.some(dependsOnTime);
	if ('or' in ast) return ast.or.some(dependsOnTime);
	if ('not' in ast) return ast.not.some(dependsOnTime);
	if ('skip' in ast) return false;
	let found = false;
	if ('bases' in ast) {
		walkBases(ast.bases, (e) => {
			if (e.k === 'call' && !e.subject && ['today', 'now'].includes(e.name.toLowerCase())) found = true;
			if ((e.k === 'ident' || e.k === 'member') && e.name.toLowerCase() === 'formula') found = true;
		});
		return found;
	}
	walk(ast.expr, (e) => {
		if (e.k === 'call' && (e.fn === 'today' || e.fn === 'now')) found = true;
	});
	return found;
}
