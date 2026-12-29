import { matchesOrError, walk, type Expr, type FilterAst } from '@oxidian/filters';
import type { FileFacts } from '@oxidian/protocol';

/*
	──────────────────────────────
	   Rules and a note whose properties can't be read
	──────────────────────────────
	Of such a note only its path is known, and what stands in its text as far as that was read. A rule that goes by those alone is
	answered as ever; so is one whose answer the properties can't change (`file.inFolder("A") && status == "x"` of a note that isn't in A).

	→ KEY: the tags and links of the text aren't all there may be, as the properties may have more. So one that is there answers, and
	  one that isn't leaves the answer open.
	→ KEY: a rule that can't be worked out hides a note that can be read, whatever else stands in it. So where some properties would make it
	  so (`date(due) + every > … && file.inFolder("A")`, with `every: so often`), its place alone is no answer.
*/

/** What is known of the text of a note whose properties can't be read (metadata's `storedFacts` keeps it beside the `error`). */
export type TextFacts = Partial<Pick<FileFacts, 'tags' | 'links' | 'embeds'>>;

/** What a rule's filter may say of a note, by what its properties are: that it matches, that it doesn't, or nothing, as it can't be worked out (`fails`). */
export interface Answers {
	yes: boolean;
	no: boolean;
	fails: boolean;
}

export const YES: Answers = { yes: true, no: false, fails: false };
export const NO: Answers = { yes: false, no: true, fails: false };
export const FAILS: Answers = { yes: false, no: false, fails: true };

const not = (says: Answers): Answers => ({ ...says, yes: says.no, no: says.yes });
/** The second is asked only where the first says yes, as filters' evaluate.ts does. */
const both = (a: Answers, b: Answers): Answers => ({ yes: a.yes && b.yes, no: a.no || (a.yes && b.no), fails: a.fails || (a.yes && b.fails) });
const either = (a: Answers, b: Answers): Answers => not(both(not(a), not(b)));

/**
 * @description What a rule's filter may say of a note whose properties can't be read.
 * @param text - what is known of its text; what is missing in it isn't known either
 */
export function unreadSays(ast: FilterAst, path: string, text: TextFacts): Answers {
	const each = (items: readonly FilterAst[]) => items.map((item) => unreadSays(item, path, text));
	if ('and' in ast) return each(ast.and).reduce(both, YES);
	if ('or' in ast) return each(ast.or).reduce(either, NO);
	if ('not' in ast) return not(each(ast.not).reduce(either, NO));
	return 'expr' in ast ? ofExpr(ast.expr, path, text) : FAILS;
}

function ofExpr(e: Expr, path: string, text: TextFacts): Answers {
	// Down a row of `&&` and `||`, and back up it (as filters' evaluate.ts does): it may be of any length.
	const row: Extract<Expr, { k: 'bin' }>[] = [];
	let first = e;
	for (; first.k === 'bin' && (first.op === '&&' || first.op === '||'); first = first.a) row.push(first);
	let says = first.k === 'not' ? not(ofExpr(first.e, path, text)) : ofPart(first, path, text);
	for (let above = row.pop(); above; above = row.pop()) says = (above.op === '&&' ? both : either)(says, ofExpr(above.b, path, text));
	return says;
}

/** What an expression says that has no `&&`, `||` or `!` around its parts. */
function ofPart(e: Expr, path: string, text: TextFacts): Answers {
	const byPath = ask(e, path, {});
	if (byPath) return byPath;
	if (isInText(e) && ask(e, path, text)?.yes) return YES;
	return { yes: true, no: true, fails: mayFail(e, path) };
}

/** Whether an expression asks for a tag or a link, so that more of them can't make it false. */
function isInText(e: Expr): boolean {
	if (e.k !== 'method' || e.target.k !== 'name' || e.target.path[0] !== 'file') return false;
	const [, field] = e.target.path;
	if (field === undefined) return e.name === 'hasTag';
	return ['tags', 'links', 'embeds'].includes(field.toLowerCase()) && ['contains', 'containsAny', 'containsAll'].includes(e.name);
}

const FIRST_DAY: Expr = { k: 'call', fn: 'date', args: [{ k: 'lit', v: '2000-01-01' }] };

/**
 * Whether some properties would make an expression one that can't be worked out: only a date, and beside it a text that is no time span
 * (`date(due) + every`). What may be a date is taken for one.
 */
function mayFail(e: Expr, path: string): boolean {
	let hasDate = false;
	let hasOdd = false;
	walk(e, (x) => {
		hasDate ||= x.k === 'call' && x.fn === 'date';
		hasOdd ||= x.k === 'bin' && (x.op === '+' || x.op === '-') && (ask({ ...x, a: FIRST_DAY }, path, {}) ?? FAILS).fails;
	});
	return hasDate && hasOdd;
}

const NOT_KNOWN = "its properties can't be read";

/** What an expression says by the path and what is known; null when it asks for more. */
function ask(e: Expr, path: string, known: TextFacts): Answers | null {
	const says = matchesOrError({ expr: e, source: '' }, { path, facts: factsOf(known) });
	if (says.ok) return says.value ? YES : NO;
	return says.error.error === NOT_KNOWN ? null : FAILS;
}

/** Facts that throw where something isn't known is read. */
function factsOf({ tags, links, embeds }: TextFacts): FileFacts {
	const notKnown = (): never => {
		throw new Error(NOT_KNOWN);
	};
	return {
		get properties() {
			return notKnown();
		},
		get tags() {
			return tags ?? notKnown();
		},
		get links() {
			return links ?? notKnown();
		},
		get embeds() {
			return embeds ?? notKnown();
		},
		hasCode: false
	};
}
