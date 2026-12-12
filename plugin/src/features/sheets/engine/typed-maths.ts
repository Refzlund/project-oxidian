/*
	──────────────────────────────
	     Typed maths in a cell
	──────────────────────────────
	A cell whose whole input is one `$…$` or `$$…$$` formula, as a note reads it, is the number the formula
	works out to (`$\frac12$` is 0.5), worked out by the note's own LaTeX reading (`calculateLatex`). The
	cell still shows the formula (`display.ts`'s `typedMaths`) and keeps it as its input
	([[Maths editor in notes]], part 9).

	  readTypedInput(input)   a cell's input as its value: `readLiteral`, plus typed maths
	  parseTypedInput(text)   the same for text without emphasis: what a filter's condition reads

	→ KEY: only where a person enters a cell's content: a cell's input as typed or loaded, a filter's
	  condition, and so a CSV import. Never where a formula turns text into a number (VALUE, text in
	  arithmetic, criteria): those follow Google Sheets, where `VALUE("$\frac12$")` is #VALUE! (decision 2).
	  So `literal.ts`, which formulas read text with, doesn't import this module.
	→ NOTE: maths with no plain number for an answer stays text: one naming a variable or a `{{…}}`, a unit,
	  a comparison, a complex number, an exact fraction, an error. A typed input has no dependencies in the
	  workbook, so it reads no variables; `=` formulas do that.
	→ NOTE: so does calculus (`\int`, `\sum`, `\prod`, `\lim`, a derivative): a bound variable reads as
	  having a value here (`nothingToRead` has no `isAssigned`), so it never posts a maths job. That keeps a
	  typed input's value the same on every load: one that waited for the engine would be text while the
	  job runs and its number once the answer is cached. Typed calculus calculating needs a typed input to
	  be a cell that waits for a job, as an `=` formula is (`workbook.ts`'s `busyCells`).
	→ GOTCHA: a cell's input is read again on every load, so a text cell that held exactly such a formula
	  loads as its number.
*/

import type { Resolver } from '../../variables/expression'
import { wholeMaths } from '../../variables/inline'
import { calculateLatex } from '../../variables/latex/calculate'
import { readLiteral, unwrapEmphasis } from './input'
import { parseLiteral, type Literal } from './literal'

/**
 * A cell's input as its value, read inside any emphasis round it: as `readLiteral`, and a formula that is
 * the whole input as the number it works out to (`**$\frac12$**` is 0.5).
 * @param input - the cell's input as stored
 */
export function readTypedInput(input: string | undefined): Literal {
	if (!input) return readLiteral(input)
	const { start, end } = unwrapEmphasis(input)
	return parseTypedInput(start === 0 && end === input.length ? input : input.slice(start, end))
}

/**
 * Typed input as a value, as `parseLiteral` reads it, and a formula that is the whole text as the number it
 * works out to. Text kept as text by a leading `'` stays text.
 * @param text - typed input, without emphasis round it
 * @example parseTypedInput('$\\frac12$') // { value: 0.5 }
 */
export function parseTypedInput(text: string | undefined): Literal {
	const literal = parseLiteral(text)
	if (typeof literal.value !== 'string' || literal.format?.kind === 'text') return literal
	const maths = typedMathsValue(literal.value.trim())
	return maths === null ? literal : { value: maths }
}

/** What typed maths may read: nothing, so a formula naming a variable or a `{{…}}` has no answer and stays text. */
const nothingToRead: Resolver = {
	variable: (name) => ({ error: `${name} has no value in typed maths` }),
	reference: () => ({ error: 'Typed maths reads no references' })
}

/** The number typed maths works out to, or null when the text isn't wholly maths or has no plain number for an answer. */
function typedMathsValue(text: string): number | null {
	const latex = wholeMaths(text)
	if (latex === null) return null
	const result = calculateLatex(latex, nothingToRead)
	// (Note maths never answers with an infinite number: it says "Not a finite number" instead.)
	return 'value' in result && typeof result.value === 'number' ? result.value : null
}
