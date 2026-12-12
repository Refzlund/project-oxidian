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
	  canBeTypedMaths(input)  whether an input may be typed maths at all (the workbook reads those in a watch)

	→ KEY: only where a person enters a cell's content: a cell's input as typed or loaded, a filter's
	  condition, and so a CSV import. Never where a formula turns text into a number (VALUE, text in
	  arithmetic, criteria): those follow Google Sheets, where `VALUE("$\frac12$")` is #VALUE! (decision 2).
	  So `literal.ts`, which formulas read text with, doesn't import this module.
	→ NOTE: maths with no plain number for an answer stays text: one naming a variable or a `{{…}}`, a unit,
	  a comparison, a complex number, an exact fraction asked for with EXACTLY, an error. A typed input has
	  no dependencies in the workbook, so it reads no variables; `=` formulas do that.
	→ KEY: calculus (`\int`, `\sum`, `\prod`, `\lim`, a derivative) and any other maths a job answers is
	  `#BUSY!` while the job runs (`busyError`, with the job), then its number. No variable has a value here
	  (`nothingToRead`), so the variable it works over is its unknown, as in a note with nothing assigned
	  above. The workbook reads typed maths as the cell's own calculation (`workbook.ts` `typedValue`): in a
	  job watch, with the cell's RAND and NOW, waiting in `busyCells` as a formula does. That keeps its value
	  the same on every load: never text while the job runs and a number once its answer is cached.
	→ NOTE: an exact answer nobody asked for is its number (∫₀¹ x² dx is 1/3, as the calculus functions
	  answer, so the cell is 0.333…), as an answer is decimal unless EXACTLY asks (Math Q5).
	→ GOTCHA: a cell's input is read again on every load, so a text cell that held exactly such a formula
	  loads as its number.
*/

import { exactToNumber } from '../../math/kinds/exact'
import { isRich } from '../../math/value'
import { pendingJob, type Resolver } from '../../variables/expression'
import { wholeMaths } from '../../variables/inline'
import { calculateLatex } from '../../variables/latex/calculate'
import { busyError, type BusyError } from '../model'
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

/**
 * What typed maths may read: nothing, so a formula naming a variable or a `{{…}}` has no answer and stays
 * text. Nothing has a value either, so calculus takes the variable it works over as its unknown.
 */
const nothingToRead: Resolver = {
	variable: (name) => ({ error: `${name} has no value in typed maths` }),
	reference: () => ({ error: 'Typed maths reads no references' }),
	isAssigned: () => false
}

/**
 * Whether an input may be typed maths: every formula has a `$` (a price such as `$5` has one too). The
 * workbook reads only these as a calculation of their own (`workbook.ts` `typedValue`).
 */
export const canBeTypedMaths = (input: string): boolean => input.includes('$')

/**
 * The number typed maths works out to; `#BUSY!` with the job while a maths job works its answer out; null
 * when the text isn't wholly maths or has no plain number for an answer.
 */
function typedMathsValue(text: string): number | BusyError | null {
	const latex = wholeMaths(text)
	if (latex === null) return null
	const result = calculateLatex(latex, nothingToRead)
	const job = pendingJob(result)
	if (job) return busyError(job, 'error' in result ? result.error : '')
	if (!('value' in result)) return null
	// (Note maths never answers with an infinite number: it says "Not a finite number" instead.)
	if (typeof result.value === 'number') return result.value
	// An exact answer asked for stays text (a cell's number can't hold it); one nobody asked for is its number.
	return isRich(result.value) && result.value.kind === 'exact' && !/EXACTLY/i.test(latex) ? exactToNumber(result.value) : null
}
