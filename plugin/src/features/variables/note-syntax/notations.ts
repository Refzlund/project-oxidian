/*
	──────────────────────────────
	   The notations maths reads
	──────────────────────────────
	One line per notation. A task adding notation (complex numbers, units, `√ π !`…) writes its module
	(readers plus rules, see `grammar.ts`) and adds it here; nothing else changes.

	→ KEY: one language (Tasks/One maths language): a note and a spreadsheet read every notation alike. A
	  spreadsheet's grammar has two more, its cells, ranges and named ranges (`cells.ts`), which a note has none
	  of, and `$…$` maths as an operand (`formula-maths.ts`), which a note reads as maths already: those are the
	  only differences, and they change no text both can read.
	→ GOTCHA: every notation widens which prose counts as a calculation (Math Q10). Run the differential
	  test (`differential.test.ts`) and look at what it reports before adding one.
*/

import { arrays } from './arrays'
import { cells } from './cells'
import { constants } from './constants'
import { commaInNumber, core } from './core'
import { dates } from './dates'
import { equations } from './equations'
import { formulaMaths, type MathsSpan } from './formula-maths'
import { fractions } from './fractions'
import { imaginary } from './imaginary'
import { notation } from './notation'
import { percentages } from './percentages'
import { questionsInWords } from './questions'
import { times } from './times'
import type { Node } from '../../sheets/engine/parse'
import { evaluatorKey, grammar, parseTokens, type Grammar, type NodeEvaluator, type Notation, type NotationNode, type ParseOptions, type Reading } from './grammar'
import { readOnto, readTokens, sourceOf, tokenize, type Token } from './tokens'
import { units } from './units'
import { words } from './words'

/** Where maths is read: in a note, or in a spreadsheet, which also has cells, ranges and named ranges. */
export type MathsPlace = 'note' | 'sheet'

/**
 * Every notation a note reads, in no particular order: readers sort by their `order`, and rules may not clash.
 *
 * → GOTCHA: a function, not a constant. These modules sit in an import cycle (notation → parse → registry →
 * … → symbolic/read → this file), so at load time some of them may not be initialised yet, depending on
 * which file a run imports first. Nothing may read them until first use.
 */
export function notations(): Notation[] {
	return [core, arrays, equations, imaginary, fractions, units, dates, times, notation, percentages, words, constants, questionsInWords]
}

/**
 * The tables of each place, built once, on first use (see `notations`). `plain sheet` is a spreadsheet's without
 * maths written in a formula: what `formula-maths.ts` checks a `$…$` against.
 */
const built: Partial<Record<MathsPlace | 'plain sheet', Grammar>> = {}

/** The tables of a place, building them on the first call. */
function tablesOf(place: MathsPlace | 'plain sheet'): Grammar {
	if (place === 'note') return (built.note ??= grammar(notations()))
	if (place === 'plain sheet') return (built[place] ??= grammar([...notations(), cells]))
	return (built.sheet ??= grammar([...notations(), cells, formulaMaths(plainSheetReaders)]))
}

/** A spreadsheet's token readers without maths written in a formula (`formula-maths.ts`, half 2 of its rule). */
const plainSheetReaders = () => tablesOf('plain sheet').readers

/** Spans already read (`formulaMathsSpans`), by `from` and text; emptied when it grows past `spansKept`. */
const spansRead = new Map<string, ReadonlyMap<number, MathsSpan>>()
const spansKept = 2000
const noSpans: ReadonlyMap<number, MathsSpan> = new Map()

/**
 * @description The `$…$` and `$$…$$` maths a spreadsheet expression holds, by where each starts, from ONE reading
 * of it by the spreadsheet's grammar (`formula-maths.ts`), for the editing tokenizer (`sheets/engine/tokens.ts`),
 * which must split the text where the grammar does. Each `$` is decided with everything read before it, as the
 * grammar decides it. Where the grammar finds a stretch it can't read (`=@A1+$\frac{A1}{2}$`, a formula that is
 * `#ERROR!`), the reading goes on after it, as the editing tokenizer goes on past an unreadable token, so its maths
 * is still never edited as references. Remembered per text, as the editing tools tokenize a formula over and over.
 * @param text - the text the expression is in
 * @param from - where the expression starts (after a formula's `=`)
 */
export function formulaMathsSpans(text: string, from: number): ReadonlyMap<number, MathsSpan> {
	if (!text.includes('$', from)) return noSpans
	const key = `${from}\u0000${text}`
	let spans = spansRead.get(key)
	if (spans) return spans
	const source = sourceOf(text)
	const tokens: Token[] = []
	for (let at: number | null = from; at !== null; ) {
		const stoppedAt = readOnto(source, tablesOf('sheet').readers, at, tokens)
		at = stoppedAt === null ? null : stoppedAt + 1
	}
	spans = new Map(tokens.flatMap((token) => (token.kind === 'maths' ? [[token.start, { end: token.end, latex: token.latex }] as const] : [])))
	if (spansRead.size >= spansKept) spansRead.clear()
	spansRead.set(key, spans)
	return spans
}

/** The tokens of maths in a note, or null when some stretch of `text` is no token. */
export function noteTokens(text: string): Token[] | null {
	return tokenize(text, tablesOf('note').readers)
}

/** How a text is read: where, from which offset, and the parser's options. */
export interface ReadOptions extends ParseOptions {
	/** In a note (the default) or a spreadsheet. */
	readonly place?: MathsPlace
	/** Where the maths starts in `text` (after a cell's `=`); the tree's positions are offsets into `text`. */
	readonly from?: number
}

/**
 * `text` as one maths expression: its tree, or null when it isn't exactly one (or holds nothing), with why when a
 * rule knows (`10 % 3`: write MOD(10, 3)).
 */
export function readMaths(text: string, options: ReadOptions = {}): Reading {
	const tables = tablesOf(options.place ?? 'note')
	const { tokens, stoppedAt } = readTokens(text, tables.readers, options.from ?? 0)
	if (stoppedAt !== null) return { node: null, at: stoppedAt }
	if (tokens.length === 0) return { node: null, at: text.length }
	const reading = parseTokens(text, tokens, tables, options)
	// A number written with a separator (`=1,000+1`) says how to write it, in a cell as in a note (rule 16).
	const separated = reading.node === null && reading.why === undefined ? commaInNumber(text, reading.at) : null
	return separated ? { node: null, why: separated.why, at: separated.start } : reading
}

/**
 * `text` as one maths expression in a note, or null when it isn't exactly one (or holds nothing).
 * @param readsTrees - whether a function of this name reads its arguments as trees, so `==` may make an
 *   equation in its arguments; without it, `==` is never maths (saved expressions are read so)
 */
export function parseNoteMaths(text: string, readsTrees?: (name: string) => boolean): Node | null {
	return readMaths(text, { readsTrees }).node
}

/** The evaluator of a notation-only node, from the notation that makes it; undefined when none does. */
export function noteEvaluator(node: NotationNode): NodeEvaluator | undefined {
	const op = node.type === 'prefix' || node.type === 'postfix' ? node.op : undefined
	return tablesOf('note').evaluators.get(evaluatorKey(node.type, op))
}
