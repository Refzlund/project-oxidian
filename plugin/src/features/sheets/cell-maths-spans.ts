/*
	──────────────────────────────
	   Maths in a cell being typed
	──────────────────────────────
	Where the cell's editor and the formula bar draw maths while a cell is typed in (`cell-text-editor.ts`),
	found by the sheet's own rules and never by a note's Markdown parser: in an expression (a `=` formula, a
	named cell's or a calculation's, a `{{=…}}`), the `$…$` the formula grammar reads as maths
	(`engine/tokens.ts`); in text, the `$…$` and `$$…$$` the grid draws as maths (`display.ts`, `holdsMaths`).
	So `=$A$1+$B$2`, `$5 and $6` and `=$tax*$rate` stay text in the editor, as they are text everywhere else.
	Pure.

	→ KEY: text kept as text by a leading `'` draws none: the grid shows it as written.
	→ GOTCHA: a note's reading of a `$` knows nothing of expressions: it reads `=$A1+$B1` as holding the maths
	  `A1+` (`variables/note-syntax/formula-maths.ts`), and `{{Budget:$x}} and {{Budget:$y}}` as maths from one
	  brace into the next. So text is read as a note reads it only outside every expression and every `{{…}}`.
*/

import type { Formula } from '../maths-editor/formulas'
import { findBraces } from '../variables/brace'
import { inlineSpans } from '../variables/inline'
import { expressionSpans, expressionTokens, keptAsText } from './engine/input'

/** A stretch of a cell's text, from its first character to just after its last. */
interface Stretch {
	from: number
	to: number
}

/** `$$`, LaTeX without a `$`, and `$$`: display maths in text, as `holdsMaths` reads it. */
const displayMaths = /\$\$[^$]+\$\$/g

/**
 * @description The formulas the cell's editor draws as maths in a cell's text (see the file note), in order,
 * never overlapping.
 * @param text - the cell's text as typed so far
 * @returns each formula's delimiters and LaTeX, as a note's formulas are told (`Formula`)
 * @example cellMathsSpans('=$2+2$').map((f) => [f.from, f.to]) // [[1, 6]]
 * @example cellMathsSpans('=$A$1+$B$2') // []: references, not maths
 */
export function cellMathsSpans(text: string): Formula[] {
	if (!text.includes('$') || keptAsText(text)) return []
	const inExpressions = (expressionTokens(text) ?? []).filter((token) => token.kind === 'maths').map((token) => formulaOver(text, token.start, token.end))
	const noNoteText: Stretch[] = [...expressionSpans(text).map(({ start, end }) => ({ from: start, to: end })), ...findBraces(text)]
	const inText = mathsInText(text).filter((span) => !noNoteText.some((stretch) => overlaps(span, stretch)))
	return [...inExpressions, ...inText.map((span) => formulaOver(text, span.from, span.to))].sort((a, b) => a.from - b.from)
}

/**
 * @description The maths a note's text would hold: each `$…$` a note's line reads (`inlineSpans`, so not a
 * price such as `$5 and $6`), and each `$$…$$` outside code and inline maths.
 * @param text - the cell's text
 */
function mathsInText(text: string): Stretch[] {
	const spans = inlineSpans(text)
	const display = [...text.matchAll(displayMaths)].map((match) => ({ from: match.index, to: match.index + match[0].length }))
	return [...spans.filter((span) => text[span.from] === '$'), ...display.filter((found) => !spans.some((span) => overlaps(found, span)))]
}

/** Whether two stretches share a character. */
const overlaps = (a: Stretch, b: Stretch): boolean => a.from < b.to && b.from < a.to

/**
 * @description A formula over its delimiters: `$$` opens display maths, `$` inline maths. Drawn in the text
 * even alone in the cell (`inText`): a cell has no lines to give a block, and text typed beside a block would
 * have nowhere to go.
 * @param text - the cell's text
 * @param from - where its opening delimiter starts
 * @param to - just after its closing delimiter
 */
function formulaOver(text: string, from: number, to: number): Formula {
	const display = text.startsWith('$$', from)
	const delimiter = display ? 2 : 1
	return { from, to, innerFrom: from + delimiter, innerTo: to - delimiter, display, inText: true }
}
