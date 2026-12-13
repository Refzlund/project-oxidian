import { escapeQuoted, unescapeQuoted } from '../pdf/core/markdown-escape'
import { readLiteral, splitInput, unwrapEmphasis } from './engine/input'
import type { CellData } from './model'

/*
	──────────────────────────────
	   A PDF quote's words in a cell
	──────────────────────────────
	A quote pasted into a sheet keeps its words in a SAFE form (`quoteWords`): every character that could start
	something in a note is written as a character reference wherever it stands, `<` `%` `!` `~` `&` `=` `{` `` ` ``
	`[` `]` `$` `\` `#` (and a leading `'`), and each `{` gets a zero-width non-joiner on both sides. Markdown
	shows a reference as its character, so the cell shows the words as the PDF has them, but no raw opener
	exists anywhere in the text: nothing a formula deletes from it (line breaks, spaces, a slice) and nothing
	written beside it (a join) can bring one together, a table cell's writer leaves it as it is, and it is never
	a formula, a named cell or a template.

	→ KEY: only cells with a `source` (a pasted quote, or what *Copy as footnote* wrote) are quote cells. They
	  are drawn as Markdown (`display.ts` `cellDrawnAsMarkdown`), edited as the words they show (`editQuote`,
	  stored again on commit), and a copy holding one says so (`clipboard.ts` `data-oxidian-quote`). Every other
	  cell behaves exactly as before, a copy of a quote's text included: that is drawn by the ordinary rule,
	  which may show its references as written.
	→ GOTCHA: a formula over a quote cell sees the stored form: `LEN` counts the references, `UPPER` keeps them
	  (`&LT;` still shows `<`), and comparing it with the words as shown (`=A1="costs $5"`), a lookup, `COUNTIF`,
	  sort order, the filter's list, Find and an export (CSV, XLSX, a chart's labels) all see the stored form.
	  A cut (`MID`, `RIGHT`) can cut a reference in two, which then shows as written. Only a formula that DECODES
	  references, or deletes the non-joiners beside braces (`SUBSTITUTE(A1, UNICHAR(8204), "")`), can make
	  something act: a `{{…}}` the page reads. That is the person's own formula.
	→ NOTE: a sheet written by an older build holds a quote cell's words in an older form; `withEscapedQuote`
	  brings it into this one as the block is read, and drops the `source` of a cell whose input is no quote.
*/

/** Each character `quoteWords` writes as a reference, and the reference. */
const references: Readonly<Record<string, string>> = {
	'<': '&lt;',
	'%': '&#37;',
	'!': '&#33;',
	'~': '&#126;',
	'&': '&amp;',
	'=': '&#61;',
	'`': '&#96;',
	'[': '&#91;',
	']': '&#93;',
	$: '&#36;',
	'\\': '&#92;',
	'#': '&#35;'
}

/** A non-joiner on each side of a `{`: deleting anything but these can never put two of the page's `{` together. */
const nonJoiner = '\u200c'
const storedBrace = `${nonJoiner}&#123;${nonJoiner}`

/**
 * A PDF's words in the form a quote cell stores (see the section note): every risky character a reference, each
 * `{` between non-joiners, a leading `'` a reference too (it would keep the cell as text and drop itself).
 * @param words - the words as the PDF has them (line breaks as `\n`)
 * @example quoteWords('Results <img src=x>') === 'Results &lt;img src&#61;x>'
 */
export function quoteWords(words: string): string {
	const stored = [...words.replace(/\r\n?/g, '\n')].map((char) => (char === '{' ? storedBrace : (references[char] ?? char))).join('')
	return stored.startsWith("'") ? `&#39;${stored.slice(1)}` : stored
}

/** Every character reference an older or this form writes, read back; `&` before anything else stays. */
const anyReference = /&(?:#(\d{1,7})|#[xX]([0-9A-Fa-f]{1,6})|(lt|gt|amp|quot|apos));/g

/** The named references `anyReference` reads. */
const namedCharacters: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

/**
 * The words a quote cell's stored form shows: the non-joiners `quoteWords` put round each `{` taken away, then
 * every character reference read. Also reads the forms older builds stored (backslash escapes, `escapeQuoted`).
 */
export function shownQuoteWords(stored: string): string {
	const unbraced = stored.replaceAll(storedBrace, '{')
	// (Backslash escapes are older builds' (`escapeQuoted`); a reference is read after them, as Markdown reads both in one pass.)
	const read = /\\[!-/:-@[-`{-~]|&(?:#\d{1,7}|#[xX][0-9A-Fa-f]{1,6}|lt|gt|amp|quot|apos);/g
	return unbraced.replace(read, (found) => {
		if (found.startsWith('\\')) return unescapeQuoted(found)
		anyReference.lastIndex = 0
		const [, decimal, hex, name] = anyReference.exec(found) ?? []
		if (name) return namedCharacters[name]
		const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? '', 16)
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : found
	})
}

/**
 * Stored words as a cell's input: as they are, behind a `'` only where the sheet would read them as something
 * else (a number, a date). `quoteWords` already keeps them from being calculated.
 */
export function quoteInput(stored: string): string {
	const literal = splitInput(stored).kind === 'literal' && readLiteral(stored).value === stored
	return literal || !stored ? stored : `'${stored}`
}

/** Whether a cell is a quote cell: it has a `source` (a pasted quote, `pdf-parts.ts`). */
export const isQuoteCell = (cell: CellData | undefined): boolean => typeof cell?.source === 'string'

/** A quote cell's input split round its emphasis (`**…**`) and its `'`: what is round the words, and the words. */
function quoteParts(input: string): { before: string; words: string; after: string; quoted: boolean } {
	const { start, end } = unwrapEmphasis(input)
	const inner = input.slice(start, end)
	const quoted = inner.startsWith("'")
	return { before: input.slice(0, start), words: quoted ? inner.slice(1) : inner, after: input.slice(end), quoted }
}

/**
 * What the editor shows for a quote cell: the words it shows, inside the emphasis round them. `storeQuote` reads
 * the edited text back.
 */
export function editQuote(input: string): string {
	const { before, words, after } = quoteParts(input)
	return `${before}${shownQuoteWords(words)}${after}`
}

/** An edited quote cell's text (`editQuote`) as its input again: the words stored, the emphasis kept. */
export function storeQuote(text: string): string {
	const { before, words, after } = quoteParts(text)
	return `${before}${quoteInput(quoteWords(words))}${after}`
}

/** Text an older build's quote forms hold: a backslash escape `escapeQuoted` writes, or a character reference. */
const olderForm = /\\[\\!\[\]`$%<#{=~&]|&(?:#\d{1,7}|lt|amp);/

/**
 * A cell read from a block, a quote cell an older build wrote brought into the stored form. Its words count as
 * a quote's only in a form a quote cell had: behind a `'` (`pdf/main` builds before the escaped form), or text
 * holding an older form's escapes or references, or the stored form already; inside any emphasis round them
 * (`**'…**`). Any other input with a `source` (a number, a formula, a named cell: a device on an older build, a
 * merge, or a fill wrote it over the quote) is no quote: its `source` goes and its input stays exactly as it is.
 * The old `"plain": true` mark goes in any case. Reading a block twice changes nothing more.
 */
export function withEscapedQuote(cell: CellData): CellData {
	const { plain: _, ...unmarked } = cell
	const marked = 'plain' in cell
	if ((!isQuoteCell(cell) && cell.plain !== true) || !cell.input) return marked ? unmarked : cell
	const { before, words, after, quoted } = quoteParts(cell.input)
	const text = splitInput(cell.input).kind === 'literal' && typeof readLiteral(cell.input).value === 'string'
	// (Words behind a `'` that neither this form nor `escapeQuoted` wrote are the oldest form's, as the PDF has
	// them: read nothing away.)
	const shown = shownQuoteWords(words)
	const raw = quoted && quoteWords(shown) !== words && escapeQuoted(unescapeQuoted(words)) !== words
	const stored = quoteWords(raw ? words : shown)
	const isQuote = quoted || (text && (olderForm.test(words) || stored === words))
	if (!isQuote) {
		const { source: _source, ...ordinary } = unmarked
		return ordinary
	}
	const input = `${before}${quoteInput(stored)}${after}`
	if (input === cell.input) return marked ? unmarked : cell
	return { ...unmarked, input }
}
