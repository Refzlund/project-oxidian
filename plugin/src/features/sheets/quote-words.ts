import { escapeQuoted, openEnd, openStart, unescapeQuoted } from '../pdf/core/markdown-escape'
import { readLiteral, splitInput, unwrapEmphasis } from './engine/input'
import type { CellData } from './model'

/*
	──────────────────────────────
	   A PDF quote's words in a cell
	──────────────────────────────
	A quote pasted into a sheet keeps its words in a SAFE form (`quoteWords`): escaped for Markdown as *Copy quote*
	writes them (`escapeQuoted`), every `=` escaped too, the first and last character sealed against what a join
	writes beside them, and the escapes a table cell's writer reads as text (`\<`, `\$`, `\%`, `\!`, `\\`) written
	as character references instead (`&lt;`, `&#36;`, `&#37;`, `&#33;`, `&#92;`). That text is Markdown that shows
	the words as written, it is never a formula, and `escapeTableCell` writes it into the values section, a
	converted table or a note paste as it is, so it stays safe wherever its text goes: another sheet, Paste
	values, AutoComplete, fill, a join, Obsidian's own paste, or a device on an older build.

	→ KEY: only cells with a `source` (a pasted quote, the PDF part footer) are quote cells. They are drawn as
	  Markdown (`display.ts` `cellDrawnAsMarkdown`), so they show the clean words, and a copy holding one says so
	  (`clipboard.ts` `data-oxidian-quote`). Every other cell behaves exactly as before, a copy of a quote's text
	  included: that is drawn and written by the ordinary rules, which keep it safe and may show its escapes.
	→ GOTCHA: a formula over a quote cell sees the stored form: `LEN` counts the escapes and references, `UPPER`
	  keeps them (and upper-cases `&lt;` to `&LT;`, which still shows `<`), and comparing it with the words as
	  shown (`=A1="costs $5"`), a lookup, `COUNTIF`, sort order, the filter's list, Find and an export (CSV, XLSX,
	  a chart's labels) all see the stored form. A formula that cuts the text (`MID`, `RIGHT`) can cut a
	  reference in two, which then shows as written; one that removes escapes on purpose (`SUBSTITUTE(A1, "\", "")`)
	  or decodes references can make a tag that loads or runs. That is the person's own formula over the words.
*/

/** The escapes `escapeTableCell` reads as text (it doubles the backslash before them), as character references. */
const asReference: Readonly<Record<string, string>> = { '\\': '&#92;', $: '&#36;', '%': '&#37;', '<': '&lt;', '!': '&#33;' }

/** Those references read back into the escapes they stand for. */
const fromReference: Readonly<Record<string, string>> = { '&#92;': '\\\\', '&#36;': '\\$', '&#37;': '\\%', '&lt;': '\\<', '&#33;': '\\!' }

/**
 * A PDF's words in the form a quote cell stores (see the section note): escaped as *Copy quote* escapes them, every
 * `=` escaped (never a formula, a named cell or a calculation), the edges sealed (`openEnd`, `openStart`), and
 * the escapes a table writer would undo written as references.
 * @example quoteWords('Results <img src=x>') === 'Results &lt;img src\\=x>'
 */
export function quoteWords(words: string): string {
	const escaped = escapeQuoted(words)
		.replace(/\\[\s\S]|=/g, (found) => (found === '=' ? '\\=' : found))
		.replace(openEnd, '$1$2\\$3')
		.replace(openStart, '\\$1')
	return escaped.replace(/\\([\s\S])/g, (found, char: string) => asReference[char] ?? found)
}

/** The words a quote cell's stored form shows (`quoteWords` read back): for Flash Fill, which matches what the grid shows. */
export function shownQuoteWords(stored: string): string {
	return unescapeQuoted(stored.replace(/\\[\s\S]|&#92;|&#36;|&#37;|&lt;|&#33;/g, (found) => fromReference[found] ?? found))
}

/**
 * Stored words as a cell's input: as they are, behind a `'` only where the sheet would read them as something else
 * (a number, a date). `quoteWords` already keeps them from being calculated.
 */
export function quoteInput(stored: string): string {
	const literal = splitInput(stored).kind === 'literal' && readLiteral(stored).value === stored
	return literal || !stored ? stored : `'${stored}`
}

/** Whether a cell is a quote cell: it has a `source` (a pasted quote, `pdf-parts.ts`). */
export const isQuoteCell = (cell: CellData | undefined): boolean => typeof cell?.source === 'string'

/** Whether text is in the stored form already (storing what it shows gives it back). */
function isStored(text: string): boolean {
	return quoteWords(shownQuoteWords(text)) === text
}

/** Whether text is as `escapeQuoted` writes it (the stored form of builds before `quoteWords`). */
function isEscaped(text: string): boolean {
	return escapeQuoted(unescapeQuoted(text)) === text
}

/**
 * A cell read from a block, a quote cell an older build wrote brought into the stored form: its words unescaped
 * behind a `'` (`pdf/main` builds before the escaped form, some with a `"plain": true` mark), or escaped by
 * `escapeQuoted` alone (the build before this one), inside any emphasis round them (`**'…**`). The old mark goes
 * in any case. Anything else is returned as it is, so reading a block twice changes nothing more.
 */
export function withEscapedQuote(cell: CellData): CellData {
	const marked = 'plain' in cell
	const { plain: _, ...unmarked } = cell
	if ((!isQuoteCell(cell) && cell.plain !== true) || !cell.input) return marked ? unmarked : cell
	const { start, end } = unwrapEmphasis(cell.input)
	const inner = cell.input.slice(start, end)
	const words = inner.startsWith("'") ? inner.slice(1) : inner
	const stored = isStored(words) ? words : quoteWords(isEscaped(words) ? unescapeQuoted(words) : words)
	const input = `${cell.input.slice(0, start)}${quoteInput(stored)}${cell.input.slice(end)}`
	if (input === cell.input) return marked ? unmarked : cell
	return { ...unmarked, input }
}
