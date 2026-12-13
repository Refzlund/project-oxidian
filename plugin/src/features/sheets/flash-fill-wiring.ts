/*
	──────────────────────────────
	    Flash Fill on the grid
	──────────────────────────────
	What Flash Fill reads from a sheet and what it writes back (`flash-fill.ts` learns): for a column, the
	block of rows its data spans, the neighbouring columns it learns from, the examples typed in it, and
	the empty cells it fills. Pure: it reads the grid through `FlashGrid`; `flash-fill-command.ts` and the
	preview (`fill-ui.svelte.ts`) wire it.

	→ KEY: the block is the data around the cell, as Excel's current region: grown while the next row or
	  column holds anything, so it ends at an empty row or column. Its other columns are the sources (left
	  ones first, each in sheet order).
	→ KEY: only EMPTY cells are written; an example, or anything else already there, stays.
	→ NOTE: a heading row (`Messy data` | `First name`) is an "example" no pattern explains. When the
	  examples don't all fit, the block's first row is tried as a heading and left out.
*/

import { columnName, type CellPosition } from './address'
import { hasMarkdown } from './display'
import { cellAt, setInputs } from './edit'
import { readLiteral, splitInput } from './engine/input'
import { flashFill, suggestFlashFill, type FlashFillResult } from './flash-fill'
import type { Spreadsheet } from './model'
import { formatCellValue } from './number-format'

/** What Flash Fill reads of a sheet. */
export interface FlashGrid {
	rows: number
	cols: number
	/** The text a cell shows (`session.drawn`); '' for an empty cell. */
	text(row: number, col: number): string
}

/** The data block around a column: where Flash Fill reads and writes. */
export interface FlashBlock {
	/** The column filled. */
	col: number
	/** The block's first and last rows. */
	top: number
	bottom: number
	/** The source columns, left ones then right ones, each in sheet order. */
	sourceCols: number[]
	/** Per row of the block, the source columns' texts. */
	sources: string[][]
	/** Row in the block → the text in the target column there (its examples, and anything else in it). */
	filled: Map<number, string>
}

/** The most rows a block reads (a whole column of a huge sheet is no example set). */
export const maxFlashRows = 10_000

/** Whether a row of a column holds anything. */
const has = (grid: FlashGrid, row: number, col: number) => col >= 0 && col < grid.cols && grid.text(row, col) !== ''

/**
 * The block of data around `at` (Excel's current region): from the cell, grown a row or column at a time
 * while the line just outside it (corners included) holds anything, so a heading row and a column not
 * filled in yet count, and an empty row or column ends it. Its columns other than `at`'s are the sources.
 * Null when nothing is next to `at`.
 */
export function flashBlock(grid: FlashGrid, at: CellPosition): FlashBlock | null {
	const { col } = at
	const box = { top: at.row, bottom: at.row, left: col, right: col }
	const inRow = (row: number) => (c: number) => has(grid, row, c)
	const inCol = (c: number) => (row: number) => row >= 0 && row < grid.rows && has(grid, row, c)
	const [left, right, above, below] = [new Edge(), new Edge(), new Edge(), new Edge()]
	for (let grew = true; grew; ) {
		grew = false
		// (Corners included: each side's line reaches one past the box at both ends.)
		if (box.left > 0 && left.holds(box.left - 1, box.top - 1, box.bottom + 1, inCol(box.left - 1))) (box.left--, (grew = true))
		if (box.right + 1 < grid.cols && right.holds(box.right + 1, box.top - 1, box.bottom + 1, inCol(box.right + 1))) (box.right++, (grew = true))
		if (box.bottom - box.top >= maxFlashRows) break
		if (box.top > 0 && above.holds(box.top - 1, box.left - 1, box.right + 1, inRow(box.top - 1))) (box.top--, (grew = true))
		if (box.bottom + 1 < grid.rows && below.holds(box.bottom + 1, box.left - 1, box.right + 1, inRow(box.bottom + 1))) (box.bottom++, (grew = true))
	}

	const sourceCols: number[] = []
	for (let c = box.left; c <= box.right; c++) if (c !== col) sourceCols.push(c)
	if (!sourceCols.length) return null

	const sources: string[][] = []
	const filled = new Map<number, string>()
	for (let row = box.top; row <= box.bottom; row++) {
		sources.push(sourceCols.map((c) => grid.text(row, c)))
		const text = grid.text(row, col)
		if (text !== '') filled.set(row - box.top, text)
	}
	return { col, top: box.top, bottom: box.bottom, sourceCols, sources, filled }
}

/**
 * One side of the growing block: the line just outside it (a row or a column), and the stretch of that line
 * already read and found empty, so growing the block reads each cell once rather than the whole side again
 * (which made a 10,000-row block take 18 seconds).
 */
class Edge {
	#line = Number.NaN
	#from = 0
	#to = -1

	/**
	 * Whether `line` holds anything from `from` to `to`, reading only what this edge hasn't already seen empty
	 * there. The box only grows, so a later stretch of the same line covers the earlier one.
	 */
	holds(line: number, from: number, to: number, filled: (at: number) => boolean): boolean {
		if (line !== this.#line) {
			this.#line = line
			this.#from = 0
			this.#to = -1
		}
		const seen = this.#to >= this.#from
		for (let at = from; at <= to; at++) {
			if (seen && at === this.#from) at = this.#to + 1
			if (at > to) break
			if (filled(at)) return true
		}
		this.#from = seen ? Math.min(from, this.#from) : from
		this.#to = seen ? Math.max(to, this.#to) : to
		return false
	}
}

/** What Flash Fill writes: each empty cell's value, and the pattern in words. */
export interface FlashWrites {
	writes: FlashWrite[]
	describe: string
}

/** The pattern learnt, and which of the block's rows it left out as a heading. */
interface Learnt {
	result: FlashFillResult
	heading: boolean
}

/**
 * Learns from a block's examples (all of them; failing that, all but a heading in its first row) and
 * lists what goes into its empty cells. Null when no pattern fits.
 */
export function flashFillBlock(block: FlashBlock): FlashWrites | null {
	const learnt = learn(block, (sources, examples, columnNames) => flashFill(sources, examples, { columnNames }))
	return learnt && writesOf(block, learnt)
}

/**
 * The preview while `typing` is typed into the block's row `row` (sheet row): the other examples and the
 * text so far (see `suggestFlashFill`). Null when it has nothing to show.
 */
export function flashFillPreview(block: FlashBlock, row: number, typing: string): FlashWrites | null {
	const at = row - block.top
	const learnt = learn(block, (sources, examples, columnNames) => {
		const others = new Map([...examples].filter(([r]) => r !== at))
		return suggestFlashFill(sources, others, { row: at, text: typing }, { columnNames })
	})
	if (!learnt) return null
	const writes = writesOf(block, learnt, at).writes
	return writes.length ? { writes, describe: learnt.result.describe } : null
}

/** Learns with every example, then without the block's first row taken as a heading. */
function learn(block: FlashBlock, run: (sources: string[][], examples: Map<number, string>, columnNames: string[]) => FlashFillResult | null): Learnt | null {
	const columnNames = block.sourceCols.map((c) => columnName(c))
	const all = run(block.sources, block.filled, columnNames)
	if (all) return { result: all, heading: false }
	if (!block.filled.has(0) || block.filled.size < 2) return null
	const withoutHeading = new Map([...block.filled].filter(([row]) => row !== 0))
	const rest = run(block.sources, withoutHeading, columnNames)
	return rest ? { result: rest, heading: true } : null
}

/**
 * The outputs for the block's empty cells below its first example (not above it, as in Excel, nor a heading
 * row, nor a row the pattern can't read).
 * @param typing - the block row an example is being typed in (the preview), which counts as an example
 */
function writesOf(block: FlashBlock, { result, heading }: Learnt, typing?: number): FlashWrites {
	const examples = [...block.filled.keys()].filter((i) => !(heading && i === 0))
	const first = Math.min(...examples, typing ?? Number.POSITIVE_INFINITY)
	const writes: { row: number; value: string }[] = []
	result.outputs.forEach((value, i) => {
		if (i <= first || value === null || value === '' || block.filled.has(i) || i === typing) return
		writes.push({ row: block.top + i, value })
	})
	return { writes, describe: result.describe }
}

/**
 * A value written as typed input that shows exactly that text, as Excel's Flash Fill writes plain values:
 * as it is when the sheet would show it so (`Priyanka`, `12`); after a `'` (kept as text, which the value
 * leaves out) when it would read or show as something else: a formula or `{{…}}` (`=1`), a number shown
 * differently (`0045`), a date, or text a cell would render as Markdown (`__init__`, `#12`).
 */
export function plainInput(value: string): string {
	if (value.startsWith("'") || splitInput(value).kind !== 'literal' || hasMarkdown(value)) return `'${value}`
	const literal = readLiteral(value)
	if (typeof literal.value === 'string' || literal.value === null) return value
	return formatCellValue(literal.value, literal.format) === value ? value : `'${value}`
}

/**
 * Writes Flash Fill's values into a column: into empty cells only (a cell holding anything, even typed
 * since the values were worked out, stays), each as plain input (`plainInput`). A value a write marks
 * `plain` is made from a PDF's words (`plainFlashWrites`): written kept as text and marked (`CellData.plain`).
 */
export function writeFlashFill(spreadsheet: Spreadsheet, sheetId: string, col: number, writes: readonly FlashWrite[]): Spreadsheet {
	const entries = writes
		.filter(({ row }) => !cellAt(spreadsheet, sheetId, { row, col })?.input)
		.map(({ row, value, plain }) => ({ row, col, input: plain ? `'${value}` : plainInput(value), plain: plain === true }))
	return entries.length ? setInputs(spreadsheet, sheetId, entries) : spreadsheet
}

/** One value Flash Fill writes. */
export interface FlashWrite {
	row: number
	value: string
	/** Made from a PDF's words (a source cell `Workbook.readsPlainText`), so written as them (`writeFlashFill`). */
	plain?: boolean
}
