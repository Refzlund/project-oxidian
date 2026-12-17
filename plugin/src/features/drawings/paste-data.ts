import type { ChartDefinition } from '../charts/definition'
import { detectDelimiter } from '../sheets/csv'
import { withDecimalPoint } from '../sheets/decimal-comma'
import { defaultChartSize } from './chart-element'
import type { Point } from './geometry'
import type { ChartElement } from './model'

/*
	──────────────────────────────
	   Pasting data and lines
	──────────────────────────────
	What a paste of plain text can become besides one text: a chart, when it is a table copied from a
	spreadsheet (tab-separated, or comma-separated with RFC 4180 quoting), or one text per line.

	→ KEY: a table is taken only when it clearly is one: two rows and two columns at least, every row as
	  wide, and a number somewhere past the first row and column (where a chart's values are). Prose with
	  commas has the shape of a CSV now and then; it never has the numbers.
	→ GOTCHA: in CSV a comma separates cells, so `1,234` unquoted is two cells. Thousands separators are
	  read only where a comma can't be a separator: in tab-separated data and inside quotes.
	→ NOTE: decimal commas (`12,5`, `1.234,5`, as Danish and German sheets copy them) are read with the
	  spreadsheet's own reader (`sheets/decimal-comma.ts`), in `;`-separated data, and in tab-separated
	  data that shows a decimal comma somewhere.
	→ GOTCHA: unlike the spreadsheet's import, this doesn't know the device's locale. A Danish table of
	  whole amounts (`8.500`, `3.000`), with no decimal comma anywhere, reads as 8.5 and 3: nothing in the
	  pasted text tells the two apart.
*/

/** One cell as read: a number, text, or null for an empty cell. */
export type PastedCell = string | number | null

/** A run of digits, optionally grouped in threes by commas, with an optional fraction and exponent. */
const grouped = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[-+]?\d+)?$/i
const plain = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i

/**
 * A cell's value: a number when it reads as one, null when empty, else its text.
 * @param raw - the cell as written, quotes already removed
 * @param thousands - whether commas grouping digits in threes may be read as thousands separators
 * @param quoted - whether it was in quotes (its spaces are then its own, not trimmed)
 */
function cellValue(raw: string, thousands: boolean, quoted: boolean, decimalComma = false): PastedCell {
	const written = raw.trim()
	if (!written) return null
	const bare = decimalComma ? withDecimalPoint(written) : written
	if (plain.test(bare)) return Number(bare)
	if (thousands && grouped.test(bare)) return Number(bare.replace(/,/g, ''))
	return quoted ? raw : written
}

/**
 * A decimal comma in tab-separated cells: `1.234,5` (points grouping thousands), or `12,5` and `3,25` (one or
 * two digits after the comma). Never `1,200`: three digits after a lone comma read as thousands.
 */
const decimalCommaCell = /^[-+\u2212]?\d{1,3}(?:\.\d{3})+,\d+$|^[-+\u2212]?\d+,\d{1,2}$/

/**
 * The cells of delimited text, by RFC 4180: a cell starting with `"` runs to the next lone `"` (`""`
 * inside it is a quote; line breaks and separators inside it are its own). Null when a quote is never
 * closed, or a closing quote is followed by anything but a separator or a line break.
 */
function splitCells(text: string, separator: string): { raw: string; quoted: boolean }[][] | null {
	const rows: { raw: string; quoted: boolean }[][] = []
	let row: { raw: string; quoted: boolean }[] = []
	let i = 0
	while (i <= text.length) {
		let raw = ''
		let quoted = false
		if (text[i] === '"') {
			quoted = true
			i++
			for (;;) {
				if (i >= text.length) return null
				if (text[i] === '"') {
					if (text[i + 1] === '"') {
						raw += '"'
						i += 2
						continue
					}
					i++
					break
				}
				raw += text[i++]
			}
		} else {
			while (i < text.length && text[i] !== separator && text[i] !== '\n' && text[i] !== '\r') raw += text[i++]
		}
		row.push({ raw, quoted })
		if (i >= text.length) {
			rows.push(row)
			break
		}
		if (text[i] === separator) {
			i++
			continue
		}
		if (text[i] === '\r' || text[i] === '\n') {
			i += text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1
			rows.push(row)
			row = []
			// (A line break that ends the text leaves no row after it.)
			if (i >= text.length) break
			continue
		}
		// Something after a closing quote that isn't a separator: not this format.
		return null
	}
	return rows
}

/**
 * Pasted text read as a table copied from a spreadsheet: tab-separated when it holds a tab, else
 * comma-separated, both with RFC 4180 quoting. Null for anything that isn't clearly a table (see the
 * section note), so it pastes as text instead.
 * @param text - the clipboard's plain text
 * @returns the rows, every one as wide; numbers as numbers, empty cells as null
 * @example parseDelimited('Year\tSales\n2023\t1,200\n2024\t1,450') // [['Year', 'Sales'], [2023, 1200], [2024, 1450]]
 */
export function parseDelimited(text: string): PastedCell[][] | null {
	// (Tabs first, as a spreadsheet copies; else `;` where the sheet's import would pick it, else commas.)
	const separator = text.includes('\t') ? '\t' : detectDelimiter(text) === ';' ? ';' : text.includes(',') ? ',' : null
	if (!separator) return null
	const cells = splitCells(text, separator)
	if (!cells) return null
	// (Trailing blank lines, as spreadsheets end their copies with one.)
	while (cells.length && cells[cells.length - 1].length === 1 && !cells[cells.length - 1][0].quoted && !cells[cells.length - 1][0].raw.trim()) cells.pop()
	if (cells.length < 2) return null
	const width = cells[0].length
	if (width < 2 || cells.some((row) => row.length !== width)) return null

	const decimalComma = separator === ';' || (separator === '\t' && cells.some((row) => row.some((cell) => decimalCommaCell.test(cell.raw.trim()))))
	// (Decimal commas come back from `withDecimalPoint` with commas grouping thousands: read those.)
	const rows = cells.map((row) => row.map((cell) => cellValue(cell.raw, decimalComma || separator === '\t' || cell.quoted, cell.quoted, decimalComma)))
	const hasValues = rows.some((row, r) => r > 0 && row.some((cell, c) => c > 0 && typeof cell === 'number'))
	return hasValues ? rows : null
}

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** A month's number (0 for January) from its name, whole or cut to three letters (`Mar`, `Mar.`, `Sept`). */
function monthOf(text: string): number | null {
	const name = text.replace(/\.$/, '')
	const found = months.findIndex((m) => m === name || m.slice(0, 3) === name || (m === 'september' && name === 'sept'))
	return found >= 0 ? found : null
}

/**
 * Where a label falls in time, and how it's written: a year (1000–2999, as a number or text), an ISO
 * date (`2024-03`, `2024-03-15`), or a month's name. Null for anything else. Only labels written the
 * same way compare.
 * → NOTE: `3/4/2024` is left out on purpose: day-first and month-first order such labels differently.
 */
function timeOf(cell: PastedCell): { kind: 'year' | 'date' | 'month'; at: number } | null {
	if (typeof cell === 'number') return Number.isInteger(cell) && cell >= 1000 && cell <= 2999 ? { kind: 'year', at: cell } : null
	if (cell === null) return null
	const text = cell.trim().toLowerCase()
	if (/^[12]\d{3}$/.test(text)) return { kind: 'year', at: Number(text) }
	const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text)
	if (iso) return { kind: 'date', at: Number(iso[1]) * 10000 + Number(iso[2]) * 100 + Number(iso[3] ?? 0) }
	const month = monthOf(text)
	return month === null ? null : { kind: 'month', at: month }
}

/**
 * Whether the labels run forward in time: every one a year, a date or a month, all written the same way,
 * each later than the one before. Fewer than two can't show an order.
 */
function inTimeOrder(labels: PastedCell[]): boolean {
	if (labels.length < 2) return false
	const times = labels.map(timeOf)
	return times.every((t, i) => t !== null && (i === 0 || (t.kind === times[0]!.kind && t.at > times[i - 1]!.at)))
}

/**
 * The chart a pasted table makes. Its first row is taken as column names when it holds only text and
 * some later row holds a number. A line chart when the first column's labels run forward in time
 * (years, dates or months), else columns.
 * @param rows - a table, as `parseDelimited` reads it
 */
export function chartFromRows(rows: PastedCell[][]): ChartDefinition {
	const [first, ...rest] = rows
	const headers = !!first && first.every((cell) => typeof cell !== 'number') && first.some((cell) => typeof cell === 'string') && rest.some((row) => row.some((cell) => typeof cell === 'number'))
	const labels = (headers ? rest : rows).map((row) => row[0])
	return { type: inTimeOrder(labels) ? 'line' : 'column', data: { rows }, headers }
}

/**
 * A chart element for a pasted table, at the default chart size, centred on `centre`.
 * @param id - the new element's id (the caller makes it, as for any pasted element)
 * @param rows - a table, as `parseDelimited` reads it
 * @param centre - where it lands, in drawing coordinates (the pointer, or the view's middle)
 */
export function chartElementFromRows(id: string, rows: PastedCell[][], centre: Point): ChartElement {
	const { w, h } = defaultChartSize
	return { id, type: 'chart', x: centre.x - w / 2, y: centre.y - h / 2, w, h, chart: chartFromRows(rows) }
}

/**
 * Pasted text as one text per line: its lines trimmed, blank ones left out.
 * @param text - the clipboard's plain text (any line breaks)
 */
export function splitLines(text: string): string[] {
	return text
		.split(/\r\n|\r|\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '')
}

/**
 * Where each of the texts made from pasted lines goes: stacked downwards, the first at `at`.
 * @param lines - the texts, in order (only their number matters)
 * @param at - the first text's top-left corner, in drawing coordinates
 * @param lineGap - from one text's top to the next one's, in drawing units
 */
export function perLineLayout(lines: readonly string[], at: Point, lineGap: number): Point[] {
	return lines.map((_, i) => ({ x: at.x, y: at.y + i * lineGap }))
}
