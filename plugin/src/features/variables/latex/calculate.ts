/*
	──────────────────────────────
	   Calculating LaTeX formulas
	──────────────────────────────
	The one entry point for working out written maths ([[Calculate LaTeX formulas]]): the note's scanner
	uses it for `$…$ =` and `$$…$$ =`, and the maths editor's "Calculations and rendered answers" part
	([[Maths editor in notes]]) calls the same two functions, so a formula answers the same wherever it is.

	  calculateLatex(latex, resolver)        the answer of a formula's LaTeX (without its `$` delimiters)
	  answerPlaceAfterMaths(text, mathsEnd)  where that answer goes: after the `=` that follows the maths

	→ KEY: the formula is read into note maths' own tree (`read.ts`) and worked out by note maths' `evaluate`,
	  so its answer is decimal unless EXACTLY asks otherwise (Math Q5), `\operatorname{EXACTLY}(\frac13)`
	  included, and its variables are the note's at the formula's place (the resolver's).
	→ NOTE: the answer is written back as note text like any other answer (Tab or a click), decimal, after
	  the `=`. Showing it typeset is [[Answers as rendered maths]].
*/

import { evaluate, type Resolver, type Result } from '../expression'
import { answerTrailing } from '../query'
import { readLatex } from './read'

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
	return 'error' in reading ? reading : evaluate(reading.node, resolver)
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
 * @example answerPlaceAfterMaths('$\\frac12$ =', 9) // { equals: 10, answerAt: 11, needsSpace: false }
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
