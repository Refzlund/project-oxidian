import { escapeQuoted, unescapeQuoted } from '../pdf/core/markdown-escape'
import { readLiteral, splitInput } from './engine/input'
import type { CellData } from './model'

/*
	──────────────────────────────
	   A PDF quote's words in a cell
	──────────────────────────────
	A quote pasted into a sheet keeps its words ESCAPED, as *Copy quote* wrote them (`escapeQuoted`: `\<img`,
	`\{` U+200C `\{`, `\&`, `<\%`, `\$`, …). An escaped text is Markdown that shows the words as written and
	can't load, embed, run or work anything out, so the protection travels inside the text itself: whatever
	copies the cell's input or value (copy and paste, Paste values, AutoComplete, fill, Flash Fill, Split,
	a sync merge, another sheet, a note) carries the escapes with it. The grid draws such text as Markdown
	(`markdown-text.ts` counts an escape as Markdown), so it shows the clean words.

	→ GOTCHA: a formula over a quote cell sees the escaped words: `LEN` counts the backslashes and the zero-width
	  non-joiners between braces, `UPPER` keeps them, `FIND("<", …)` finds the one after a backslash. And one
	  that cuts the text (`MID`, `RIGHT`, `REGEXEXTRACT`, `SUBSTITUTE(…, "\", "")`) can cut an escape off its
	  character: a quote's `\<img …>` sliced from its `<` is a tag again. That is the person's own formula
	  over the words; nothing marks its result.
	→ NOTE: a sheet written before this (a `pdf/main` build) holds a quote cell's words unescaped behind a
	  `'`, with its `source`, and some a `"plain": true` mark: `withEscapedQuote` escapes them once, as the
	  block is read.
*/

/**
 * A quote's escaped words as a cell's input: as they are, behind a `'` only where the sheet would otherwise
 * calculate them (a leading `=`, `$x =`, `{{…}}`) or read them as something else (a number, a date). A `'` cell
 * is drawn as written, so its escapes show; escaped words rarely need one (`\$x`, `\{`).
 * @param escaped - words as `escapeQuoted` writes them
 */
export function quoteInput(escaped: string): string {
	const literal = splitInput(escaped).kind === 'literal' && readLiteral(escaped).value === escaped
	return literal || !escaped ? escaped : `'${escaped}`
}

/** Whether words are already as `escapeQuoted` writes them (escaping them again changes nothing). */
function isEscaped(words: string): boolean {
	return escapeQuoted(unescapeQuoted(words)) === words
}

/**
 * A cell read from a block, with a quote's words written before they were stored escaped brought up to date:
 * a cell with a `source` (only quote cells have one) or the old `"plain": true` mark, whose input is unescaped
 * words behind a `'`, gets them escaped (`quoteInput`). The old mark goes in any case. Anything else is
 * returned as it is, so reading a block twice changes nothing more.
 */
export function withEscapedQuote(cell: CellData): CellData {
	const marked = 'plain' in cell
	const quote = typeof cell.source === 'string' || cell.plain === true
	const words = quote && cell.input?.startsWith("'") ? cell.input.slice(1) : null
	if (!marked && (words === null || isEscaped(words))) return cell
	const { plain: _, ...next } = cell
	if (words !== null && !isEscaped(words)) next.input = quoteInput(escapeQuoted(words))
	return next
}
