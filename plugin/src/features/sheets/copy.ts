/*
	──────────────────────────────
	     Copy and paste in a sheet
	──────────────────────────────
	Cells copied inside the plugin keep what was typed, their styles and their merges, so pasting them
	shifts formulas like Sheets does (`=A1*2` copied one row down becomes `=A2*2`). What reaches the
	system clipboard is only text and an HTML table (see `clipboard.ts`); this is the richer copy kept
	beside it, used when the clipboard still holds the same text.

	→ KEY: pasted comments are COPIES on new threads (`copyThread`), one per target cell, so pasting one
	  cell over a range gives each target its own conversation, as Google Sheets does. Without `copyThread`
	  no comments are pasted. A cut moves cells (`move.ts`) and keeps its threads.
*/

import { formatCell, type CellPosition, type CellRange } from './address'
import { mergeCells, pasteBlock, type BlockCell } from './edit'
import { emphasisOf, wrapInEmphasis } from './emphasis'
import { bareEqualsAsText, unwrapEmphasis } from './engine/input'
import { shiftFormula } from './engine/refs'
import type { CellData, Spreadsheet } from './model'
import { copiedComments, type CopyThread } from './comment-cells'

/** Cells copied from a sheet. */
export interface CopiedCells {
	/** The id of the sheet they came from. */
	sheet: string
	range: CellRange
	/** Each position's cell line (null when it has none), row by row. */
	rows: (CellData | null)[][]
	/** Merges wholly inside the range, relative to its top-left cell. */
	merges: CellRange[]
	/** Each cell's value written so it can be typed back (for "Paste values only"). */
	values: string[][]
	/**
	 * Which of `values` are a PDF's words (`Workbook.readsPlainText`: a quote cell, or a formula over one), so
	 * they are pasted with its mark (`CellData.plain`); absent, none are.
	 */
	plainValues?: boolean[][]
	/**
	 * Where each row was in the copied range (0 is its first row), when rows were left out of the copy
	 * (filtered ones, `skipHiddenRows`); absent, row `i` came from row `i`. A row's formulas shift by how
	 * far that row moves, so `=A5*2` copied from row 5 still reads its own row once the rows above close up.
	 */
	sourceRows?: number[]
}

/**
 * Copies a range.
 * @param valueText - A cell's value written so it can be typed back (`editText` of its value).
 * @param plainValue - Whether a cell's value is a PDF's words (`CopiedCells.plainValues`); absent, none are.
 */
export function copyCells(
	spreadsheet: Spreadsheet,
	sheetId: string,
	range: CellRange,
	merges: readonly CellRange[],
	valueText: (row: number, col: number) => string,
	plainValue?: (row: number, col: number) => boolean
): CopiedCells {
	const lines = new Map<string, CellData>()
	for (const cell of spreadsheet.cells) if (cell.sheet === sheetId) lines.set(cell.cell, cell)
	const rows: (CellData | null)[][] = []
	const values: string[][] = []
	const plainValues: boolean[][] = []
	for (let row = range.start.row; row <= range.end.row; row++) {
		const line: (CellData | null)[] = []
		const texts: string[] = []
		const plain: boolean[] = []
		for (let col = range.start.col; col <= range.end.col; col++) {
			line.push(lines.get(formatCell({ row, col })) ?? null)
			texts.push(valueText(row, col))
			plain.push(plainValue?.(row, col) ?? false)
		}
		rows.push(line)
		values.push(texts)
		plainValues.push(plain)
	}
	const inside = merges
		.filter((m) => m.start.row >= range.start.row && m.end.row <= range.end.row && m.start.col >= range.start.col && m.end.col <= range.end.col)
		.map((m) => shiftRange(m, -range.start.row, -range.start.col))
	return { sheet: sheetId, range, rows, merges: inside, values, ...(plainValue && { plainValues }) }
}

/** What a paste takes from the copied cells. */
export type PasteMode = 'all' | 'values' | 'formats'

/**
 * Pastes copied cells with their top-left cell at `at`. With `area` a whole multiple of the copied size,
 * the copy repeats to fill it, each repeat's formulas shifted to its own place.
 * @param copyThread - makes each copied comment's new thread (a full paste only); absent, no comments are pasted
 */
export function pasteCopied(spreadsheet: Spreadsheet, copied: CopiedCells, sheetId: string, at: CellPosition, mode: PasteMode = 'all', area?: CellRange, copyThread?: CopyThread): Spreadsheet {
	const height = copied.rows.length
	const width = copied.rows[0]?.length ?? 0
	if (!height || !width) return spreadsheet
	const span = area ? { rows: area.end.row - area.start.row + 1, cols: area.end.col - area.start.col + 1 } : null
	const tiled = !!span && span.rows % height === 0 && span.cols % width === 0
	const origin = tiled ? area!.start : at
	const tiles = tiled ? { rows: span.rows / height, cols: span.cols / width } : { rows: 1, cols: 1 }

	let out = spreadsheet
	for (let tr = 0; tr < tiles.rows; tr++) {
		for (let tc = 0; tc < tiles.cols; tc++) {
			const place = { row: origin.row + tr * height, col: origin.col + tc * width }
			const dCol = place.col - copied.range.start.col
			const block: BlockCell[][] = copied.rows.map((row, r) => {
				// Each row moves from where it was copied to where it lands (rows left out of the copy close up).
				const dRow = place.row + r - (copied.range.start.row + (copied.sourceRows?.[r] ?? r))
				return row.map((cell, c) => {
					if (mode === 'values') return { input: copied.values[r][c], plain: copied.plainValues?.[r]?.[c] === true }
					const look: BlockCell = { style: cell?.style ?? {}, format: cell?.format ?? null }
					if (mode === 'formats') return look
					const comments = copyThread && copiedComments(cell?.comments, copyThread)
					return { ...look, input: cell?.input === undefined ? undefined : shiftFormula(cell.input, dRow, dCol), plain: cell?.plain === true, ...(comments && { comments }) }
				})
			})
			out = mode === 'formats' ? pasteLooks(out, sheetId, place, block, copied.rows) : pasteBlock(out, sheetId, place, block)
			if (mode === 'all' && copied.merges.length) out = mergeCells(out, sheetId, copied.merges.map((m) => shiftRange(m, place.row, place.col)))
		}
	}
	return out
}

/**
 * The format painter's stroke: the look of the picked-up cells (style, number format, emphasis) painted
 * over `target`, repeated to fill it when it is a whole multiple of their size (one cell's look fills any
 * selection); what the target cells hold is left as it is. "Paste formatting only" of the same cells.
 */
export function paintLooks(spreadsheet: Spreadsheet, source: CopiedCells, sheetId: string, target: CellRange): Spreadsheet {
	return pasteCopied(spreadsheet, source, sheetId, target.start, 'formats', target)
}

/**
 * Pastes only styles and formats, leaving what was typed. The Markdown emphasis round a copied cell's
 * input is part of its look, so it goes round the target's value in place of the target's own (`**5**`
 * pasted onto `*7*` gives `**7**`).
 *
 * @param sources - the copied cells, for the emphasis round their inputs
 */
function pasteLooks(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, block: readonly BlockCell[][], sources: readonly (readonly (CellData | null)[])[]): Spreadsheet {
	const typed = new Map(spreadsheet.cells.filter((c) => c.sheet === sheetId).map((c) => [c.cell, c.input]))
	const withInputs = block.map((row, r) =>
		row.map((cell, c) => {
			const target = typed.get(formatCell({ row: at.row + r, col: at.col + c }))
			return { style: cell.style, format: cell.format, input: target && restyled(target, sources[r]?.[c]?.input) }
		})
	)
	return pasteBlock(spreadsheet, sheetId, at, withInputs)
}

/** A target input with its own emphasis taken off and the source's put round what is inside. */
function restyled(target: string, source: string | undefined): string {
	const { start, end, layers } = unwrapEmphasis(target)
	const content = layers.length ? target.slice(start, end) : target
	const emphasis = emphasisOf(source)
	return Object.keys(emphasis).length ? wrapInEmphasis(content, emphasis) : bareEqualsAsText(content)
}

/**
 * Rows turned into columns: row `r`, column `c` lands at row `c`, column `r`. Short rows are padded with
 * `blank`, so the result is rectangular.
 *
 * @example transposeRows([['a', 'b'], ['1', '2']], '') // [['a', '1'], ['b', '2']]
 */
export function transposeRows<T>(rows: readonly (readonly T[])[], blank: T): T[][] {
	const width = Math.max(0, ...rows.map((row) => row.length))
	return Array.from({ length: width }, (_, c) => rows.map((row) => (c < row.length ? row[c] : blank)))
}

/**
 * "Paste transposed" of cells copied here: rows become columns, each cell keeping its style, number
 * format and emphasis, merges turned the same way.
 *
 * → NOTE: a formula's references shift by how far ITS cell moved, as a plain paste shifts them; they
 *   aren't transposed (Excel turns references into the pasted block round as well). So `=A1*2` two
 *   cells right of A1 still reads two cells left of itself wherever it lands.
 *
 * @param at - Where the transposed block's top-left cell goes.
 * @param copyThread - makes each copied comment's new thread; absent, no comments are pasted
 * @returns The cells to paste and the merges to make, placed at `at`.
 */
export function transposeCopied(copied: CopiedCells, at: CellPosition, copyThread?: CopyThread): { block: BlockCell[][]; merges: CellRange[] } {
	const block = copied.rows.map((row, r) =>
		row.map((cell, c): BlockCell => {
			// Row r, column c lands at row at.row + c, column at.col + r.
			const dRow = at.row + c - (copied.range.start.row + (copied.sourceRows?.[r] ?? r))
			const dCol = at.col + r - (copied.range.start.col + c)
			const comments = copyThread && copiedComments(cell?.comments, copyThread)
			const input = cell?.input === undefined ? undefined : shiftFormula(cell.input, dRow, dCol)
			return { style: cell?.style ?? {}, format: cell?.format ?? null, input, plain: cell?.plain === true, ...(comments && { comments }) }
		})
	)
	const merges = copied.merges.map((m) => ({ start: { row: at.row + m.start.col, col: at.col + m.start.row }, end: { row: at.row + m.end.col, col: at.col + m.end.row } }))
	return { block: transposeRows(block, {}), merges }
}

/** A range moved by some rows and columns. */
function shiftRange(range: CellRange, dRow: number, dCol: number): CellRange {
	return { start: { row: range.start.row + dRow, col: range.start.col + dCol }, end: { row: range.end.row + dRow, col: range.end.col + dCol } }
}
