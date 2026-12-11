/*
	──────────────────────────────
	     Test workbooks (tests only)
	──────────────────────────────
	Builds small spreadsheets from `{ A1: '1', B2: '=A1*2' }` maps, so tests read like the grid.
*/

import { parseCell } from '../address'
import type { CellValue, Spreadsheet } from '../model'
import { Workbook, type ExternalResolver, type WorkbookOptions } from './workbook'

/** Cells by A1 address (`'Sheet 2'!A1` for another sheet) → input. */
export type CellInputs = Record<string, string>

/** The cell a test formula is put in: far from the data, so ranges and spills don't meet it. */
export const scratchCell = 'ZZ1000'

/**
 * A spreadsheet with "Sheet 1" (id s1) plus any extra sheets, and the given cells. A key like
 * `Data!B2` puts the cell on the sheet named Data.
 * @param sheetNames - extra sheets after "Sheet 1", given ids s2, s3…
 */
export function spreadsheetWith(cells: CellInputs, sheetNames: string[] = [], names: Spreadsheet['names'] = []): Spreadsheet {
	const sheets = ['Sheet 1', ...sheetNames].map((name, i) => ({ sheet: `s${i + 1}`, name, order: i }))
	return {
		header: { type: 'oxidian-sheet', version: 1 },
		sheets,
		cells: Object.entries(cells).map(([address, input]) => {
			const bang = address.lastIndexOf('!')
			const sheetName = bang === -1 ? 'Sheet 1' : address.slice(0, bang).replace(/^'|'$/g, '')
			const sheet = sheets.find((s) => s.name === sheetName)?.sheet ?? 's1'
			return { sheet, cell: address.slice(bang + 1), input }
		}),
		names,
		charts: [],
		broken: []
	}
}

/** A workbook over `spreadsheetWith(cells)`. */
export function workbookWith(cells: CellInputs, options: { sheets?: string[]; names?: Spreadsheet['names']; external?: ExternalResolver } & WorkbookOptions = {}): Workbook {
	return new Workbook(spreadsheetWith(cells, options.sheets, options.names), options.external, options)
}

/** The value of a cell of sheet s1 by A1 address. */
export function valueOf(book: Workbook, address: string, sheetId = 's1'): CellValue {
	const cell = parseCell(address)
	if (!cell) throw new Error(`Not a cell: ${address}`)
	return book.value(sheetId, cell.row, cell.col)
}

/**
 * A cell's whole result: its value, or the full array when it spilled (read back from the
 * spilled cells).
 */
export function resultOf(book: Workbook, address: string, sheetId = 's1'): CellValue | CellValue[][] {
	const anchor = parseCell(address)
	if (!anchor) throw new Error(`Not a cell: ${address}`)
	const owns = (row: number, col: number) => {
		const source = book.spillSource(sheetId, row, col)
		return source !== null && source.row === anchor.row && source.col === anchor.col
	}
	if (!owns(anchor.row + 1, anchor.col) && !owns(anchor.row, anchor.col + 1)) return book.value(sheetId, anchor.row, anchor.col)
	let rows = 1
	while (owns(anchor.row + rows, anchor.col)) rows++
	let cols = 1
	while (owns(anchor.row, anchor.col + cols)) cols++
	const out: CellValue[][] = []
	for (let r = 0; r < rows; r++) {
		const line: CellValue[] = []
		for (let c = 0; c < cols; c++) line.push(book.value(sheetId, anchor.row + r, anchor.col + c))
		out.push(line)
	}
	return out
}

/** A formula's result in a sheet holding `cells`, calculated in the scratch cell. */
export function calc(formula: string, cells: CellInputs = {}, options: WorkbookOptions = {}): CellValue | CellValue[][] {
	const book = workbookWith({ ...cells, [scratchCell]: formula }, options)
	return resultOf(book, scratchCell)
}
