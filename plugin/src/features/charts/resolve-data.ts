/*
	──────────────────────────────
	      Resolving chart data
	──────────────────────────────
	Turns where a chart's numbers come from (`ChartDataSource`) into the rectangle of values the chart
	component draws (`ChartTable`), for a chart in a note. Pure: the note's text, its variables and the
	sheets arrive through `DataContext`, so this is tested without Obsidian.

	→ KEY: expressions are worked out as a calculation at the chart's place sees them: `$x` is the value
	  assigned ABOVE the block (for a table, above the cell's row), never one further down.
	→ KEY: a cell is worked out only when it uses a variable or a `{{…}}`, or calls a function written in
	  capitals, as formulas write them (`SUM(1, 2)`, `DET($A)`, `EXACTLY(1/3)`); plain `10 - 2` or `3/4`
	  stays as written, since in a table it is as likely a score or a date as a sum. So do a name no
	  function has (`Smith(2020)`) and one not in capitals: a cell has no `=` saying it is maths, and
	  `Year(2026)` as a label is likelier than YEAR of the serial 2026. A one-letter name is always in
	  capitals, so Sheets' `T` and `N` never count by themselves: `T(10)` is a temperature's label.
	→ NOTE: RAND and NOW in a cell read the note's seeded source, which the chart's host sets around
	  `resolveData` (`withVolatile`), so each redraw an arriving answer causes asks for the same jobs.
	→ GOTCHA: a cell that can't be worked out becomes a gap (`null`) and is listed in `problems`, so the
	  chart still draws and the block can say which cell is wrong.
*/

import { chartNumber } from '../math/coerce'
import { isRich, type Rich } from '../math/value'
import { childNodes, type Node } from '../sheets/engine/parse'
import { evaluate, formatValue, parseStrict, type Resolver, type Result } from '../variables/expression'
import { parseReference, type ReferenceTarget } from '../variables/reference'
import { isFunction } from '../variables/spreadsheet-functions'
import { formatCell, parseSheetRangeReference, quoteSheetName, type SheetRangeReference } from '../sheets/address'
import type { ChartCell, ChartDataSource, ChartTable } from './definition'
import { findTables, readLooseNumber } from './markdown-table'
import { withoutMarkTags } from '../formatting/marks'

/** A sheet range named in a chart: the note and the cells. */
export interface RangeTarget {
	/** The note's name as written (`Budget`), resolved like a link from the chart's note. */
	note: string
	cells: SheetRangeReference
}

/** What resolving needs from the note holding the chart. */
export interface DataContext {
	/** Where the chart's block starts in the note: expressions in typed rows see the values above it. */
	position: number
	/** The note's text, for `{ table }`. */
	noteText?: string
	/** Values as seen at an offset of the note; absent (Variables off): cells with expressions stay as text. */
	resolverAt?: (position: number) => Resolver
	/** Reads a sheet range; the value is a 2D array of cells (one cell's is the value itself). Absent: ranges can't be read here. */
	readRange?: (target: RangeTarget) => Result
}

/** A cell that couldn't be worked out. */
export interface CellProblem {
	/** Its row and column in the data, 0-based, the header row counting as row 0. */
	row: number
	column: number
	/** Why, in words. */
	message: string
}

/** Resolved data, or why there is none. */
export type DataResult = { table: ChartTable; problems: CellProblem[] } | { error: string }

/**
 * Reads a chart's data.
 * @param source - the definition's `data`
 * @param context - the note's text, values and sheets
 * @returns the table (with any cells that failed listed in `problems`), or an error saying why there's none
 */
export function resolveData(source: ChartDataSource, context: DataContext): DataResult {
	const data = source as Record<string, unknown>
	if (Array.isArray(data.rows)) return resolveRows(data.rows as unknown[], context)
	if (typeof data.table === 'string') return resolveTable(data.table, context)
	if (typeof data.range === 'string') return resolveRange(data.range, context)
	return { error: "The chart's data says nowhere to read from." }
}

/** Typed rows: numbers as they are, text read as a number when it is one, expressions worked out at the block. */
function resolveRows(rows: unknown[], context: DataContext): DataResult {
	const problems: CellProblem[] = []
	const resolver = context.resolverAt?.(context.position)
	const read = cellReader()
	const table = rows.map((row, r) =>
		(Array.isArray(row) ? row : [row]).map((cell, c) => {
			const { value, problem } = read(cell, resolver)
			if (problem) problems.push({ row: r, column: c, message: problem })
			return value
		})
	)
	return { table: { rows: table }, problems }
}

/**
 * `readCell` for one chart's cells, which stops working cells out at the first answer still being worked
 * out (a maths job's): every later expression waits as it does, so a chart of many such cells asks for one
 * new answer per drawing, not one per cell at once; it is drawn again when the answer arrives.
 */
function cellReader(): (cell: unknown, resolver: Resolver | undefined) => { value: ChartCell; problem?: string } {
	let waiting: string | null = null
	return (cell, resolver) => {
		if (waiting !== null && typeof cell === 'string' && cell.trim() && resolver) {
			const node = parseStrict(cell.trim())
			if ((node && usesValues(node, cell.trim())) || cell.includes('{{')) return { value: null, problem: waiting }
		}
		const read = readCell(cell, resolver)
		if (read.pending) waiting = read.problem ?? waiting
		return read
	}
}

/** A Markdown table of the note, by its block id. */
function resolveTable(id: string, context: DataContext): DataResult {
	const wanted = id.trim().replace(/^#?\^?/, '')
	if (!wanted) return { error: 'Pick the table to chart: its block id is empty.' }
	if (context.noteText === undefined) return { error: "This note's tables can't be read here." }
	const table = findTables(context.noteText).find((t) => t.id === wanted)
	if (!table) return { error: `There's no table with the block id ^${wanted} in this note.` }
	const problems: CellProblem[] = []
	const read = cellReader()
	const rows = table.rows.map((row, r) => {
		const resolver = context.resolverAt?.(table.rowOffsets[r])
		return row.map((text, c) => {
			const { value, problem } = read(text, resolver)
			if (problem) problems.push({ row: r, column: c, message: problem })
			return value
		})
	})
	return { table: { rows }, problems }
}

/**
 * The note and cells a chart's range names: `{{Budget:A1:C4}}` or `Budget:A1:C4`.
 * @returns the target, or why the text isn't one (in words for the block's error line)
 */
function rangeTarget(text: string): RangeTarget | { error: string } {
	const inner = text.trim().replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '')
	if (!inner) return { error: 'Type the range to chart, such as {{Budget:A1:C12}}.' }
	// (First: `A1:C4` alone would otherwise read as the cell C4 of a note called "A1".)
	if (parseSheetRangeReference(inner)) return { error: `Name the sheet ${inner} is in, such as {{Budget:${inner}}}.` }
	const target: ReferenceTarget | null = parseReference(inner)
	if (!target || target.kind !== 'property' || !target.cells || !target.note) {
		return { error: `"${text.trim()}" isn't a sheet range. Write it like {{Budget:A1:C12}}.` }
	}
	return { note: target.note, cells: target.cells }
}

/**
 * The link to the sheet cell behind a point of a chart whose data is a range, so a click can open the
 * spreadsheet there: `Budget#C4`, or `Budget#'Sheet 2'!C4` on another sheet than the first.
 * @param range - the chart's `data.range`, as written
 * @param row - the row in the table handed to the chart (`PointInfo.row`; the header row counts)
 * @param column - the column in that table
 * @returns the link text, or null when the range can't be read
 */
export function rangeCellLink(range: string, row: number, column: number): string | null {
	const target = rangeTarget(range)
	if ('error' in target) return null
	const { sheet, range: cells } = target.cells
	const cell = formatCell({ row: cells.start.row + row, col: cells.start.col + column })
	return `${target.note}#${sheet ? `${quoteSheetName(sheet)}!` : ''}${cell}`
}

/** A sheet's range: `{{Budget:A1:C4}}` or `Budget:A1:C4`. */
function resolveRange(text: string, context: DataContext): DataResult {
	const target = rangeTarget(text)
	if ('error' in target) return target
	if (!context.readRange) return { error: "Sheet ranges can't be read here." }
	const result = context.readRange(target)
	if ('error' in result) return { error: result.error }
	const value = result.value
	const grid = Array.isArray(value) ? value.map((row) => (Array.isArray(row) ? row : [row])) : [[value]]
	return { table: { rows: grid.map((row) => row.map(sheetCell)) }, problems: [] }
}

/**
 * A sheet's cell value as a chart cell: anything that isn't a number, text or true/false (an error) is a gap. A
 * rich value is its number (an exact value's float, a quantity's amount, a date's serial), else a gap.
 */
function sheetCell(value: unknown): ChartCell {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'string' || typeof value === 'boolean') return value
	return isRich(value) ? chartNumber(value) : null
}

/**
 * Whether a parsed cell is worth working out: it reads a variable or a reference, or calls a function that
 * exists, written in capitals and longer than one letter, anywhere in it (see the header). Any other call
 * doesn't count by itself, though a variable or reference in its arguments still does.
 * @param text - the cell as parsed: the parser upper-cases a call's name, so its spelling is read from here
 * @returns true when the cell is to be worked out, false when it stays as written
 */
function usesValues(node: Node, text: string): boolean {
	if (node.type === 'variable' || node.type === 'external') return true
	if (node.type === 'call' && node.name.length > 1 && isFunction(node.name)) {
		const written = text.slice(node.start, node.start + node.name.length)
		if (written === node.name) return true
	}
	return childNodes(node).some((child) => usesValues(child, text))
}

/** A `{{…}}` written anywhere in a text, outside an expression (`About {{$n}} people`). */
const referenceInText = /\{\{([^{}\n]+)\}\}/g

/**
 * One cell, as written in typed rows or a table.
 * @param cell - a number, text or `null` as written
 * @param resolver - values at the cell's place; absent: expressions stay as written
 * @returns the cell's value, and a problem when it couldn't be worked out (the value is then `null`);
 *   `pending` when that is because an answer is still being worked out
 */
export function readCell(cell: unknown, resolver: Resolver | undefined): { value: ChartCell; problem?: string; pending?: true } {
	if (cell === null || cell === undefined) return { value: null }
	if (typeof cell === 'number') return { value: Number.isFinite(cell) ? cell : null }
	if (typeof cell === 'boolean') return { value: cell }
	if (typeof cell !== 'string') return { value: null, problem: 'Not a number or text' }
	// (A styled table cell's marks are its look, not its value: `<o-3>1234.5</o-3>` is 1234.5.)
	const text = withoutMarkTags(cell).trim()
	if (text === '') return { value: null }

	if (resolver) {
		const node = parseStrict(text)
		if (node && usesValues(node, text)) {
			const result = evaluate(node, resolver)
			if ('error' in result) return result.job ? { value: null, problem: result.error, pending: true } : { value: null, problem: result.error }
			return valueCell(result.value)
		}
		if (text.includes('{{')) {
			// Text with references in it: each reference becomes its value, as a note shows it.
			let failed: string | undefined
			let pending: true | false = false
			const shown = text.replace(referenceInText, (whole, raw: string) => {
				const target = parseReference(raw)
				if (!target) return whole
				const result = resolver.reference(target)
				if ('error' in result) {
					failed ??= result.error
					pending ||= !!result.job
					return whole
				}
				return formatValue(result.value)
			})
			if (failed) return pending ? { value: null, problem: failed, pending } : { value: null, problem: failed }
			return { value: readLooseNumber(shown) ?? shown }
		}
	}
	return { value: readLooseNumber(text) ?? text.replace(/\\([\\`*_{}[\]()#+\-.!|$])/g, '$1') }
}

/** A worked-out value as a chart cell. */
function valueCell(value: unknown): { value: ChartCell; problem?: string } {
	if (typeof value === 'number') return Number.isFinite(value) ? { value } : { value: null, problem: 'Not a finite number' }
	if (typeof value === 'string') return { value: readLooseNumber(value) ?? value }
	if (typeof value === 'boolean') return { value }
	if (value === null || value === undefined) return { value: null }
	if (isRich(value)) return richCell(value)
	if (Array.isArray(value) && value.length === 1 && !Array.isArray(value[0])) return valueCell(value[0])
	if (Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1) return valueCell(value[0][0])
	return { value: null, problem: `Holds a list or object, not one value: ${formatValue(value)}` }
}

/** A worked-out rich value as a chart cell: its number, or a gap saying why there is none (`3 + 4i` can't be plotted). */
function richCell(value: Rich): { value: ChartCell; problem?: string } {
	const number = chartNumber(value)
	return number === null ? { value: null, problem: `Not a number that can be charted: ${formatValue(value)}` } : { value: number }
}
