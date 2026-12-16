/*
	──────────────────────────────
	   Calculating LaTeX formulas
	──────────────────────────────
	The one entry point for working out written maths ([[Calculate LaTeX formulas]]): the note's scanner
	uses it for `$…$ =` and `$$…$$ =`, and the maths editor's "Calculations and rendered answers" part
	([[Maths editor in notes]]) calls the same two functions, so a formula answers the same wherever it is.

	  calculateLatex(latex, resolver)        the answer of a formula's LaTeX (without its `$` delimiters)
	  answerPlaceAfterMaths(text, mathsEnd)  where that answer goes: after the `=` that follows the maths
	  equalsInMaths(text, region)            or, for `$\frac12=$`, after the maths, its `=` moved out when written
	  calculateQuery(query, resolver)        the answer of any query holding LaTeX, `$\frac12$ + 1 =` included
	  answerChange(query, insert, text)      the edit that writes an answer into the text

	→ KEY: the formula is read into note maths' own tree (`read.ts`) and worked out by note maths' `evaluate`,
	  so its answer is decimal unless EXACTLY asks otherwise (Math Q5), `\operatorname{EXACTLY}(\frac13)`
	  included, and its variables are the note's at the formula's place (the resolver's).
	→ NOTE: the answer is written back as note text like any other answer (Tab or a click), decimal, after
	  the `=`. Showing it typeset is [[Answers as rendered maths]].
	→ KEY: the variable calculus works over is the calculus' own, whatever the resolver holds (`withLocals`,
	  with the reader's `locals`): `\frac{d}{dx} x^3` differentiates in x below `**$x = 2**` (Math Q3), as a
	  definite integral, a sum or a limit, whose variable the reader renames, always did. The name is
	  unassigned for the whole formula: a function reading trees next to it (SIMPLIFY) takes it as an unknown
	  too. One the formula also writes as `\$x` isn't local, so a `\$x` outside the calculus is the note's; but
	  inside a derivative, an integral, a sum or a limit in x, every x, `\$x` too, is the calculus' own (the
	  reader renames it, or D and INTEGRAL take it as their unknown: `formula-of.ts` `argumentBinder`).
*/

import { mapChildNodes, type Node } from '../../sheets/engine/parse'
import type { InlineCalculation } from '../brace'
import { evaluate, freeVariablesOf, parseStrict, type Resolver, type Result } from '../expression'
import { answerTrailing } from '../query'
import type { MathsRegion, Query } from '../scan'
import { inlineSpans } from '../inline'
import { readLatex, type LatexReading } from './read'

/**
 * The answer of a LaTeX formula: read as note maths and worked out with `resolver`'s variables.
 * @param latex - the formula's LaTeX, without the `$` or `$$` around it
 * @param resolver - the note's variables and references as of the formula's place
 * @returns the value, or why there is none (LaTeX that can't be read is an error, as is one waiting on
 *   the calculus functions, `\int` and `\sum`)
 * @example calculateLatex('\\frac{1}{2} + \\frac{1}{3}', resolver) // { value: 0.8333333333333333 }
 */
export function calculateLatex(latex: string, resolver: Resolver): Result {
	const reading = readLatex(latex)
	return 'error' in reading ? reading : evaluate(reading.node, withLocals(resolver, reading.locals))
}

/**
 * `resolver` with `locals` unassigned, so a function reading trees (D, INTEGRAL) takes each as its unknown;
 * a name read as a value still reads the resolver's. Built member by member, as a resolver may be a class
 * whose methods read its own fields.
 * @param locals - the variables the formula's calculus works over (`LatexReading`'s `locals`)
 */
function withLocals(resolver: Resolver, locals: ReadonlySet<string>): Resolver {
	if (locals.size === 0) return resolver
	const { calculation, isAssigned } = resolver
	return {
		variable: (name) => resolver.variable(name),
		reference: (target) => resolver.reference(target),
		...(calculation && { calculation: (target: InlineCalculation) => calculation.call(resolver, target) }),
		// (Without `isAssigned` a resolver counts every name as assigned.)
		isAssigned: (name) => !locals.has(name) && (isAssigned ? isAssigned.call(resolver, name) : true),
		...(resolver.exact && { exact: true })
	}
}

/** Where a formula's answer goes, as offsets into the text it was found in. */
export interface MathsAnswerPlace {
	/** The `=` after the maths. */
	equals: number
	/** Where the answer is shown and written: after the `=` and the spaces after it. */
	answerAt: number
	/** No space after the `=`, so writing the answer adds one. */
	needsSpace: boolean
}

/**
 * Where the answer of the maths ending at `mathsEnd` goes: the maths asks for one when an `=` follows it on
 * its line (spaces between are fine) with nothing after the `=` but spaces, a closing bold or italic
 * marker, or a table cell's border, as for any calculation (`query.ts`). Null when it asks for none, so an
 * answer already written after the `=` (`$\frac12$ = 0.5`) is text and nothing more is shown.
 * @param text - the note, or a drawing text box's or cell's text
 * @param mathsEnd - just after the maths' closing `$` or `$$`
 * @example answerPlaceAfterMaths('$\\frac12$ =', 9) // { equals: 10, answerAt: 11, needsSpace: true }
 */
export function answerPlaceAfterMaths(text: string, mathsEnd: number): MathsAnswerPlace | null {
	const lineEnd = text.indexOf('\n', mathsEnd)
	const rest = text.slice(mathsEnd, lineEnd === -1 ? text.length : lineEnd).replace(/\r$/, '')
	const equals = /^[^\S\n]*=/.exec(rest)
	if (!equals) return null
	const after = answerTrailing.exec(rest.slice(equals[0].length))
	if (!after) return null
	const at = mathsEnd + equals[0].length - 1
	const spaces = after[1].length
	return { equals: at, answerAt: at + 1 + spaces, needsSpace: spaces === 0 }
}

/*
	──────────────────────────────
	   The = inside the formula
	──────────────────────────────
	`$\frac12=$` asks as `$\frac12$ =` does: the answer shows after the closing `$`, and writing it moves the `=`
	out (`answerChange`), so the note holds `$\frac12$ = 0.5`. Only an `=` that is the formula's last character
	(spaces aside), with nothing after the maths on its line but what may follow any asking `=`.

	→ KEY: such a formula is also how typeset maths is written (`$f(x)=$`, the start of a definition), so one
	  that doesn't calculate, because it can't be read or uses a letter nothing assigns, is text: it shows no
	  answer and no marker (`isTypesetText`). An `=` after the maths is plainly asking, and shows why it failed.
*/

/** The error of a formula whose `=` inside it asked for nothing after all (see the KEY above): never shown. */
const typesetTextError = 'Typeset maths ending in =, not a calculation'

/** A relation or escape just before an `=` (`x \le =`), which makes it no asking `=`. */
const relationEnd = /(?:[=<>!:\\≤≥≠≈]|\\(?:le|leq|leqslant|ge|geq|geqslant|lt|gt|ne|neq|approx|equiv|sim|simeq|cong|propto|coloneqq))$/

/** A character of a quote's or callout's markers at a line's start (`> `, `> > `). */
const quoteMark = /[> \t]/

/** Whether an error is the one for typeset maths ending in `=` (`calculateQuery`), which nothing shows. */
export const isTypesetText = (error: string): boolean => error === typesetTextError

/** A formula whose last character, spaces aside, is the `=` asking for its answer (see above), in the text it is in. */
export interface EqualsInMaths {
	/** The formula's LaTeX before that `=`: what is worked out. */
	expression: string
	/** The `=` and the spaces before it, which writing the answer moves out of the maths. */
	equals: { from: number; to: number }
	/** Where the answer goes: after the closing `$` and the spaces after it. */
	answerAt: number
	/** No space after the closing `$`. */
	needsSpace: boolean
}

/**
 * The `=` inside a maths region that asks for its answer (see above), or null when there is none.
 * @param text - the note, or a drawing text box's or cell's text
 * @param region - the maths region, `$…$` or `$$…$$`
 * @example equalsInMaths('$\\frac12=$', region) // { expression: '\\frac12', equals: { from: 8, to: 9 }, answerAt: 10, needsSpace: true }
 */
export function equalsInMaths(text: string, region: MathsRegion): EqualsInMaths | null {
	// (The cheap test first: this runs for every formula on every change of the note.)
	const asking = /=\s*$/.test(region.latex) ? /^([\s\S]*?)\s*=\s*$/.exec(region.latex) : null
	// `==`, `<=`, `\ge=`, `!=`, `:=` and `\=` compare, define or escape; they ask for nothing.
	if (!asking || !asking[1].trim() || relationEnd.test(asking[1])) return null

	const lineEnd = text.indexOf('\n', region.to)
	const rest = text.slice(region.to, lineEnd === -1 ? text.length : lineEnd).replace(/\r$/, '')
	const after = answerTrailing.exec(rest)
	if (!after) return null

	// The `=` is the last character before the closing delimiter, spaces aside: found in the note itself, as the
	// region's LaTeX leaves out a quote's markers. So does this search: a closing `$$` on a line of its own in a
	// quote or callout (`> $$`) has the line's markers before it.
	let at = region.to - (region.display ? 2 : 1) - 1
	while (at > region.from) {
		if (/\s/.test(text[at])) {
			at--
			continue
		}
		if (text[at] !== '>') break
		// Back over the markers only, never to the line's start: a scan to it for each formula would make a long
		// line of formulas take time growing with its length squared.
		let markers = at
		while (markers > region.from && quoteMark.test(text[markers - 1])) markers--
		if (text[markers - 1] !== '\n') break
		at = markers - 1
	}
	if (text[at] !== '=') return null
	let from = at
	while (from > region.from && /[ \t]/.test(text[from - 1])) from--
	const spaces = after[1].length
	return { expression: asking[1], equals: { from, to: at + 1 }, answerAt: region.to + spaces, needsSpace: spaces === 0 }
}

/**
 * The change that writes an answer into its text: `insert` (what `answerToWrite` or `latexToWrite` gives) at the
 * answer's place, and for a formula asking with an `=` inside it, that `=` moved out after the maths, so
 * `$\frac12=$` becomes `$\frac12$ = 0.5`. Every writer goes through this (`answer-actions.ts`
 * `answerInsertChange`: Tab, a click, Alt-click and the answer menu), or it would leave `$\frac12=$ 0.5`.
 * @param query - the calculation the answer is for, placed in `text`
 * @param insert - the answer as it is written, with its spacing
 * @param text - the text the calculation is in
 * @example answerChange(query, ' 0.5', '$\\frac12=$') // { from: 8, to: 10, insert: '$ = 0.5' }
 */
export function answerChange(query: Pick<Query, 'answerAt' | 'end' | 'equalsInMaths'>, insert: string, text: string): { from: number; to: number; insert: string } {
	if (!query.equalsInMaths) return { from: query.answerAt, to: query.answerAt, insert }
	const { from, to } = query.equalsInMaths
	// One change from the `=` on: what follows it up to the closing `$`, ` =`, the spaces after the maths, and the
	// answer with its own spacing (` 0.5`, or `0.5` after a space).
	const kept = `${text.slice(to, query.end)} =${text.slice(query.end, query.answerAt)}`
	return { from, to: query.answerAt, insert: kept + insert }
}

/*
	──────────────────────────────
	 Formulas inside a calculation
	──────────────────────────────
	`EXACTLY($\frac12*\frac13$) =` and `$\frac12$ + 1 =`: a `$…$` formula in a calculation is the value it works
	out to. The scanner finds such a calculation by reading each formula as a variable whose name is as long
	(`operandText`), so the calculation's own offsets hold; working it out puts each formula's tree in that
	variable's place, so EXACTLY reaches inside it as it reaches inside any part of the calculation.
*/

/** Characters that tell a formula's stand-in variable from the others on its line: one each. */
const operandMarks = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** A formula in a calculation's text (`operandText`): offsets from its opening `$` to just after its closing one. */
export interface Operand {
	from: number
	to: number
	/** Its LaTeX, without its own asking `=` when it has one. */
	latex: string
	/** It ends in the `=` asking for the calculation's answer (`1 + $\frac12=$`), so its stand-in ends in one too. */
	asks?: boolean
}

/**
 * `text` with each inline formula in `regions` written as a variable of the same length (`$_0___`), so note maths
 * reads the calculation around it; one that `asks` as a variable followed by `=` (`$_0__=`), so the calculation
 * reads up to it. A formula right before a name's character (`$a+$b`, whose second `$` is the variable's) stays as
 * it is, as the stand-in would run into that name.
 * @param text - a calculation, or a line holding one
 * @param regions - the formulas, in order
 * @returns the text, and each stand-in variable's name (without `$`) with its formula's LaTeX
 */
export function operandText(text: string, regions: readonly Operand[]): { text: string; operands: Map<string, string> } {
	const operands = new Map<string, string>()
	let written = text
	for (const region of regions) {
		// The name's width: all but the `$`, and the `=` of one that asks.
		const width = region.to - region.from - 1 - (region.asks ? 1 : 0)
		if (operands.size === operandMarks.length || width < 2 || /[\p{L}\p{N}_]/u.test(text[region.to] ?? '')) continue
		const name = `_${operandMarks[operands.size]}${'_'.repeat(width - 2)}`
		operands.set(name, region.latex)
		written = `${written.slice(0, region.from)}$${name}${region.asks ? '=' : ''}${written.slice(region.to)}`
	}
	return { text: written, operands }
}

/**
 * A query's answer when it holds LaTeX: a maths region's (`$\frac12$ =`, `$\frac12=$`), or a calculation's with
 * formulas inside it (`$\frac12$ + 1 =`). One asking with a formula's own `=` that can't be read or uses a letter
 * nothing assigns is typeset text (`isTypesetText`).
 * @param query - a query with `latex` or `maths` set
 * @param resolver - the note's variables as of the query's place
 */
export function calculateQuery(query: Query, resolver: Resolver): Result {
	const reading = readQuery(query)
	const result: Result = 'error' in reading ? reading : evaluate(reading.node, withLocals(resolver, reading.locals))
	if (!query.equalsInMaths || !('error' in result) || result.job) return result
	if ('error' in reading) return { error: typesetTextError }
	// Free variables only: the calculus' own (a sum's k, a derivative's x) are bound by its function, not the note's.
	const unassigned = [...freeVariablesOf(reading.node, () => true)].some((name) =>
		resolver.isAssigned ? !resolver.isAssigned(name) : 'error' in resolver.variable(name)
	)
	return unassigned ? { error: typesetTextError } : result
}

/**
 * A calculation's formulas as offsets into its expression. Where the expression was edited since it was scanned
 * (the answer menu works out `EXACTLY(…)` around it before writing it), they are found in it again, in order, by
 * Obsidian's own reading of inline maths (`inlineSpans`).
 */
function operandsIn(query: Query): Operand[] {
	const stored = (query.maths ?? []).map((region) => ({ ...region, from: region.from - query.start, to: region.to - query.start }))
	const { expression } = query
	const inPlace = stored.every(({ from, to }) => expression[from] === '$' && expression[to - 1] === '$')
	if (inPlace) return stored
	const found = inlineSpans(expression).filter(({ from }) => expression[from] === '$')
	return found.length === stored.length ? found.map(({ from, to }, i) => ({ ...stored[i], from, to })) : stored
}

/**
 * A query holding LaTeX read as one tree: a maths region's LaTeX, or a calculation with each formula's tree in its
 * stand-in's place (see above), with the variables their calculus works over; or why it can't be read.
 */
export function readQuery(query: Query): LatexReading {
	if (!query.maths) return readLatex(query.expression)
	const { text, operands } = operandText(query.expression, operandsIn(query))
	// (An asking formula's stand-in ends in `=`, which is the query's own and no part of the calculation.)
	const node = parseStrict(text.replace(/=$/, ''))
	if (!node) return { error: 'Not a calculation' }
	const read = new Map<string, Node>()
	const locals = new Set<string>()
	for (const [name, latex] of operands) {
		const reading = readLatex(latex)
		if ('error' in reading) return reading
		read.set(name, reading.node)
		for (const local of reading.locals) locals.add(local)
	}
	const spliced = (part: Node): Node => (part.type === 'variable' && read.has(part.name) ? read.get(part.name)! : mapChildNodes(part, spliced))
	return { node: spliced(node), locals }
}
