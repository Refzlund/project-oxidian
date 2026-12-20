/*
	──────────────────────────────
	   Typeset answers in cells
	──────────────────────────────
	A cell whose value reads better as maths (an exact fraction, an interval, a unit with a power, an
	expression) is drawn typeset under the "Typeset answers" setting, by the same rule as a note's answers
	([[Answers as rendered maths]]). Only the drawing changes: the cell's text is still `shownText`, so its
	value, sorting, copy, CSV, xlsx and `=` formulas are exactly as before.

	→ KEY: no second renderer. The grid draws the `$…$` this gives through the same Markdown path that draws
	  typed maths (`display.ts` `drawnAsMarkdown`, `markdown-cells.svelte.ts`): Obsidian's MathJax, or the
	  maths editor's static drawing while that is on.
	→ KEY: a number format wins. Only a cell showing its value's own text is typeset: none, or Automatic, by
	  `effectiveFormat` (a format implied by typing or by a referenced cell counts, as it decides the text).
	→ NOTE: "Always" typesets every rich value but a date and an amount of money, whose cell text follows
	  their own date and currency formats. Plain numbers, text and TRUE/FALSE stay text in every mode, so
	  they keep their number format, locale and alignment.
	→ NOTE: the LaTeX writes numbers as a note does (`answerLatex`: 12 digits, `.` for the decimal point),
	  not in the device's locale as cell text is.
	→ NOTE: a fraction is `\frac`, the line's size, whatever size a note's answers are written at: a cell is
	  one line high, and nothing inserts a cell's drawing anywhere.
*/

import { isCurrencyCode } from '../math/units/currency-units'
import { isRich } from '../math/value'
import { answerLatex } from '../variables/typeset'
import type { TypesetMode } from '../variables/typeset-modes'
import type { ShownText } from './display'
import { busyIn, type CellValue, type NumberFormat } from './model'

/**
 * @description What the grid draws for a cell whose value is typeset: its value's LaTeX as inline maths
 * (`$\frac{1}{3}$`), or null to draw its text as before.
 * @param value - the cell's calculated value
 * @param shown - what the cell shows as text (`shownText`); a named cell showing what is written is never typeset
 * @param format - the format the cell shows its value in (`effectiveFormat`)
 * @param mode - the "Typeset answers" setting
 * @example typesetCell(exact(1n, 3n), { text: '1/3', written: false }, undefined, 'needed') // '$\\frac{1}{3}$'
 * @example typesetCell(exact(1n, 3n), { text: '33%', written: false }, { kind: 'percent' }, 'needed') // null
 */
export function typesetCell(value: CellValue, shown: ShownText, format: NumberFormat | undefined, mode: TypesetMode): string | null {
	if (mode === 'never' || shown.written) return null
	// (A format with no `kind` is none: it shows the value as automatic does.)
	if (format?.kind && format.kind !== 'automatic') return null
	// (A value still being worked out anywhere in it shows "working…", never a half-drawn answer.)
	if (!isRich(value) || busyIn(value) !== null) return null

	const latex = answerLatex(value, 'frac')
	if (!latex) return null
	if (mode === 'needed') return latex.needed ? `$${latex.latex}$` : null
	const ownFormat = value.kind === 'date' || (value.kind === 'quantity' && isCurrencyCode(value.unit))
	return ownFormat ? null : `$${latex.latex}$`
}
