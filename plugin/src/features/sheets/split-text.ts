/*
	──────────────────────────────
	     Split text to columns
	──────────────────────────────
	Excel's Text to Columns and Sheets' "Split text to columns": each cell of one column split at a
	separator, the first part staying in the cell and the rest going into the columns to its right. The
	separator is guessed from the column's own texts, as Sheets' "Detect automatically" does. Pure.

	→ NOTE: a part in `"…"` is quoted as in CSV (`"Smith, J",5` is two parts), so text exported from
	  elsewhere splits the way it was written. Parts are trimmed (`a, b` gives `a` and `b`), and a
	  space separator treats a run of spaces as one, since aligned text pads with several.
*/

import { withDecimalPoint } from './decimal-comma'
import { cellAt, setInputs } from './edit'
import { splitInput, unwrapEmphasis } from './engine/input'
import { currencySource, parseLiteral } from './engine/literal'
import { keepingEmphasis } from './emphasis'
import type { Spreadsheet } from './model'

/** A separator the split offers by name. */
export interface NamedSeparator {
	/** The text it splits at. */
	text: string
	/** How the dialog names it. */
	label: string
}

/** The separators offered and guessed among, in the order a guess prefers them when several fit. */
export const namedSeparators: readonly NamedSeparator[] = [
	{ text: '\t', label: 'Tab' },
	{ text: ';', label: 'Semicolon' },
	{ text: ',', label: 'Comma' },
	{ text: ' ', label: 'Space' }
]

/**
 * Guesses the separator of some texts: the first of `namedSeparators` that splits every text holding
 * anything into the same number of parts, at least two. Failing that, the one splitting the most texts
 * at all (the first on a tie), and a comma when none splits any.
 *
 * @param texts - The column's texts; blank ones don't count.
 * @example guessSeparator(['Oslo; Norway', 'Rome; Italy']) // ';'
 */
export function guessSeparator(texts: readonly string[]): string {
	const filled = texts.filter((text) => text.trim() !== '')
	let best = ','
	let bestSplit = 0
	for (const { text: separator } of namedSeparators) {
		const counts = filled.map((text) => splitText(text, separator).length)
		if (counts.length && counts[0] >= 2 && counts.every((n) => n === counts[0])) return separator
		const split = counts.filter((n) => n >= 2).length
		if (split > bestSplit) {
			best = separator
			bestSplit = split
		}
	}
	return best
}

/**
 * Splits one text at a separator (see the section note): CSV quotes are honoured for a one-character
 * separator, parts are trimmed, and a space separator takes a run of spaces as one.
 *
 * @param separator - What to split at; any text (a custom separator may be several characters). Empty: the text stays whole.
 * @returns The parts, at least one (an empty text gives `['']`).
 * @example splitText('"Smith, J", 5', ',') // ['Smith, J', '5']
 */
export function splitText(text: string, separator: string): string[] {
	if (!separator) return [text]
	if (separator === ' ') return text.trim() === '' ? [''] : text.trim().split(/ +/)
	if (separator.length > 1) return text.split(separator).map((part) => part.trim())
	return splitQuoted(text, separator)
}

/** Splits at a one-character separator outside `"…"`, as CSV does; `""` inside quotes is a quote. Unquoted parts are trimmed. */
function splitQuoted(text: string, separator: string): string[] {
	const parts: string[] = []
	let at = 0
	for (;;) {
		while (text[at] === ' ' && separator !== ' ') at++
		let part = ''
		let quoted = false
		if (text[at] === '"') {
			const close = closingQuote(text, at + 1)
			if (close !== -1) {
				part = text.slice(at + 1, close).replace(/""/g, '"')
				quoted = true
				at = close + 1
			}
		}
		const next = text.indexOf(separator, at)
		const rest = text.slice(at, next === -1 ? text.length : next)
		part = quoted ? part + rest.trimEnd() : rest.trim()
		parts.push(part)
		if (next === -1) return parts
		at = next + separator.length
	}
}

/** Where the quote closing a quoted part is (a lone `"`, not a doubled one), or -1 when it never closes (the quote is then literal). */
function closingQuote(text: string, from: number): number {
	for (let i = from; i < text.length; i++) {
		if (text[i] !== '"') continue
		if (text[i + 1] === '"') {
			i++
			continue
		}
		return i
	}
	return -1
}

/** One row of a planned split: where it is and the parts its text gives. */
export interface SplitRow {
	row: number
	parts: string[]
}

/** What splitting a column would do, for the dialog's preview and warning. */
export interface SplitPlan {
	/** The rows split, in order. */
	rows: SplitRow[]
	/** The most parts any row gives: the split writes this many columns. */
	width: number
	/** Cells holding something in the columns to the right that the split would write over. */
	overwritten: number
}

/**
 * Plans splitting a column (see the section note).
 *
 * @param texts - Each row's text to split, by sheet row: a typed value inside its emphasis, or what a formula shows.
 * @param separator - What to split at.
 * @param filledAt - Whether a cell holds something, for counting the cells the split would write over.
 */
export function planSplit(texts: ReadonlyMap<number, string>, col: number, separator: string, filledAt: (row: number, col: number) => boolean): SplitPlan {
	const rows: SplitRow[] = []
	let width = 1
	for (const [row, text] of texts) {
		const parts = splitText(text, separator)
		rows.push({ row, parts })
		width = Math.max(width, parts.length)
	}
	let overwritten = 0
	for (const { row } of rows) for (let c = col + 1; c < col + width; c++) if (filledAt(row, c)) overwritten++
	return { rows, width, overwritten }
}

/**
 * Writes a planned split: each row's parts into its cell and the cells to its right, as many columns as
 * the widest row needs (a shorter row's missing parts clear those cells). Each cell keeps its Markdown
 * emphasis, as typing over it would; a part that would read as a formula (`=x`) is written as text.
 * @param plainRows - rows whose text is a PDF's words (`Workbook.readsPlainText`): their parts are written
 *   kept as text and marked (`CellData.plain`), with no emphasis round them
 */
export function applySplit(spreadsheet: Spreadsheet, sheetId: string, col: number, plan: SplitPlan, plainRows: ReadonlySet<number> = new Set()): Spreadsheet {
	const entries: { row: number; col: number; input: string | undefined; plain: boolean }[] = []
	for (const { row, parts } of plan.rows) {
		const plain = plainRows.has(row)
		for (let i = 0; i < plan.width; i++) {
			const part = parts[i] ?? ''
			const at = { row, col: col + i }
			const text = !plain && splitInput(part).kind === 'literal' ? part : `'${part}`
			const input = !part ? undefined : plain ? text : keepingEmphasis(cellAt(spreadsheet, sheetId, at)?.input, text)
			entries.push({ ...at, input, plain: plain && !!part })
		}
	}
	return setInputs(spreadsheet, sheetId, entries)
}

/**
 * The text a cell offers to a split: a typed value inside its emphasis (`**a,b**` splits `a,b`), or for a
 * formula, what it shows.
 *
 * @param shown - What the cell shows, for formulas.
 */
export function splitSource(input: string | undefined, shown: string): string {
	if (!input) return ''
	if (splitInput(input).kind !== 'literal') return shown
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/*
	──────────────────────────────
	   Offering a split after paste
	──────────────────────────────
	Plain text without tabs pastes as one cell per line, as in Excel and Sheets. When its lines are
	comma- or semicolon-separated, the paste offers to split them (`pastedSplitSeparator`); it never
	splits on its own, since `Smith, John` or `1.250,50 kr` is one value written with a comma.
*/

/** A weekday leading a long date (`Monday, December 1, 2026`), which typing doesn't read but the rest of the date it does. */
const weekdayPrefix = /^(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\.?,?\s+/i

/** An amount's currency before or after it (`kr 1.250,50`, `1.250,50 DKK`): group 1 or 2 is the amount. */
const currencyAffix = new RegExp(`^(?:${currencySource})\\s*(.+)$|^(.+?)\\s*(?:${currencySource})$`, 'i')

/**
 * Whether a pasted line is one value written with a comma rather than comma-separated text: what typing
 * reads as a number, date, time, currency, percent or boolean (`$1,250`, `Dec 1, 2026`), the same with
 * a weekday in front (`Monday, December 1, 2026`), or a number written with a decimal comma, maybe
 * with a currency or `%` (`1.250,50 kr`, `€99,95`, `12,5 %`, `−2,5`, `1 250,50`). A blank line counts
 * as one.
 */
export function readsAsOneValue(line: string): boolean {
	const text = line.trim().replace(weekdayPrefix, '')
	if (!text || typeof parseLiteral(text).value !== 'string') return true
	const amount = currencyAffix.exec(text)
	const core = (amount ? (amount[1] ?? amount[2]) : text).trim()
	return withDecimalPoint(core) !== core
}

/**
 * The separator to offer splitting pasted text at, or null for none: the text has no tab (tab-separated
 * text already pastes into columns), has two lines or more, every line splits into two parts or more at
 * the separator guessed (a comma or a semicolon), and not every line is one value (`readsAsOneValue`).
 *
 * @example pastedSplitSeparator('Smith, John\nDoe, Jane') // ','
 * @example pastedSplitSeparator('1.250,50 kr\n99,95 kr') // null
 */
export function pastedSplitSeparator(text: string): string | null {
	if (text.includes('\t')) return null
	const lines = text
		.replace(/^\uFEFF/, '')
		.split(/\r\n|\r|\n/)
		.filter((line) => line.trim() !== '')
	if (lines.length < 2 || lines.every(readsAsOneValue)) return null
	const separator = guessSeparator(lines)
	if (separator !== ',' && separator !== ';') return null
	return lines.every((line) => splitText(line, separator).length >= 2) ? separator : null
}
