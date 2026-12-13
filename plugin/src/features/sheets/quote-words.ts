import { escapeQuoted, unescapeQuoted } from '../pdf/core/markdown-escape'
import { readLiteral, splitInput, unwrapEmphasis } from './engine/input'
import type { CellData } from './model'

/*
	──────────────────────────────
	   A PDF quote's words in a cell
	──────────────────────────────
	A quote pasted into a sheet keeps its words in a SAFE form (`quoteWords`): every character that could start
	something in a note is written as a character reference wherever it stands, `<` `%` `!` `~` `&` `=` `{` `` ` ``
	`[` `]` `$` `\` `#` (and a leading `'`), and each `{` gets a zero-width non-joiner on both sides, written
	as a reference too (`&#8204;`). Markdown shows a reference as its character, so the cell shows the words as
	the PDF has them (but for `*` and `_` pairs, which show as emphasis, as `escapeQuoted`'s words always did),
	while no raw opener exists anywhere in the text. A formula that deletes characters from it (line breaks,
	spaces, anything outside ASCII, a slice) or text written beside it (a join) cannot bring one together, a
	table cell's writer leaves it as it is, and it is never a formula, a named cell or a template.

	→ KEY: only cells with a `source` (a pasted quote, or what *Copy as footnote* wrote) are quote cells. They
	  are drawn as Markdown (`display.ts` `cellDrawnAsMarkdown`), edited as the words they show (`editQuote`,
	  stored again on commit), and a copy holding one says so (`clipboard.ts` `data-oxidian-quote`). Every other
	  cell behaves exactly as before, a copy of a quote's text included: that is drawn by the ordinary rule,
	  which may show its references as written (so does Ctrl/Cmd+Enter from a quote edit into other cells).
	→ GOTCHA: what a sheet ACTION makes from a quote's words is stored the same way, since the words it works
	  from are the shown ones: Flash Fill (`flash-fill-command.ts` `quoteFlashWrites`), the editor.
	→ GOTCHA: a formula over a quote cell sees the stored form: `LEN` counts the references, `UPPER` keeps them
	  (`&LT;` still shows `<`), and comparing it with the words as shown (`=A1="costs $5"`), a lookup, `COUNTIF`,
	  sort order, the filter's list, Find and an export (CSV, XLSX, a chart's labels) all see the stored form.
	  A cut (`MID`, `RIGHT`) can cut a reference in two, which then shows as written. A formula that DECODES
	  references, or takes out the referenced non-joiners beside braces (`SUBSTITUTE(A1, "&#8204;", "")`), can
	  make a `{{…}}` the page reads. That is the person's own formula.
	→ NOTE: a sheet written by an older build holds a quote cell's words in an older form; `withEscapedQuote`
	  brings it into this one as the block is read, and drops the `source` of a cell whose input is no quote
	  (see there for which forms count, and the first builds' forms it cannot tell from a person's input).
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

/**
 * A non-joiner on each side of a `{`, as a reference: deleting characters (spaces, line breaks, anything outside
 * ASCII) can never put two of the page's `{` together, nor can taking a non-joiner out unless the formula knows
 * its reference.
 */
const storedBrace = '&#8204;&#123;&#8204;'
/** The brace as the build before wrote it, the non-joiners as characters: read, never written. */
const rawJoinedBrace = '\u200c&#123;\u200c'

/**
 * A PDF's words in the form a quote cell stores (see the section note): every risky character a reference, each
 * `{` between referenced non-joiners, a leading `'` a reference too (it would keep the cell as text and drop itself).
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
	const unbraced = stored.replaceAll(storedBrace, '{').replaceAll(rawJoinedBrace, '{')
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

/** Raw words holding something that loads or runs as Markdown: a tag, Templater, an image, code, a `{{`, a fence. */
const actsRaw = /<[A-Za-z/!?%]|!\[|`|\{\{|~~~/

/**
 * The words an older build's quote cell holds, read as that build wrote them: escapes and references read away
 * (`shownQuoteWords`), but for words behind a `'` that neither `escapeQuoted` nor a stored form wrote, which are
 * the oldest form's raw words, as the PDF has them (a backslash in them is the PDF's own).
 * @param words - the input without its emphasis and its `'`
 * @param quoted - whether a `'` stood before them
 */
function olderWords(words: string, quoted: boolean): string {
	const shown = shownQuoteWords(words)
	const raw = quoted && quoteWords(shown) !== words && escapeQuoted(unescapeQuoted(words)) !== words
	return raw ? words : shown
}

/**
 * A cell read from a block, a quote cell an older build wrote brought into the stored form. Which inputs with a
 * `source` count as a quote's words:
 * - the stored form itself (`'` only before a number or a date), which stays as it is;
 * - any other text with no `'`: every `pdf/main` build wrote a quote's words as text, escaped (`escapeQuoted`,
 *   `&lt;`, the stored forms' references) or raw (the first builds), so they are read that way and stored again;
 * - text behind a `'` (the builds before the escaped form) only when it carries the old `"plain"` mark, holds an
 *   older escape or reference, or holds something that acts as raw Markdown (`actsRaw`). Other `'`-text beside a
 *   source is what a person typed (`'=A1`, `'$5`) on a device or in a merge that kept the source: it stays as it is.
 * Anything else (a number, a formula, a named cell, a template, a date) is no quote: its `source` goes and its
 * input stays exactly as it is. The old `"plain": true` mark goes in any case. Reading a block twice changes
 * nothing more.
 * → GOTCHA: the first two builds (`549af0f`, `5256519`) wrote a quote's words as they were, so a quote that reads
 *   as a formula or a template (`=CHAR(60)&…`, `x {{$secret}} y`) cannot be told from one a person typed over a
 *   quote, and is read as theirs; so is a `'`-quote of `109ff33` with nothing in it that acts (it loses its link).
 */
export function withEscapedQuote(cell: CellData): CellData {
	const { plain: _, ...unmarked } = cell
	const marked = 'plain' in cell
	if ((!isQuoteCell(cell) && cell.plain !== true) || !cell.input) return marked ? unmarked : cell
	const { before, words, after, quoted } = quoteParts(cell.input)
	const asInput = (stored: string) => `${before}${quoteInput(stored)}${after}`
	if (asInput(quoteWords(shownQuoteWords(words))) === cell.input) return marked ? unmarked : cell

	const text = splitInput(cell.input).kind === 'literal' && typeof readLiteral(cell.input).value === 'string'
	const isQuote = text && (!quoted || cell.plain === true || olderForm.test(words) || actsRaw.test(words))
	if (!isQuote) {
		const { source: _source, ...ordinary } = unmarked
		return ordinary
	}
	return { ...unmarked, input: asInput(quoteWords(olderWords(words, quoted))) }
}
