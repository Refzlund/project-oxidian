/*
	──────────────────────────────
	   Writing a spreadsheet note
	──────────────────────────────
	What a cell shows, and a spreadsheet note's text with its values section written afresh, from a
	calculated workbook: shared by the sheet view, embeds edited in place and blocks turned into tables.
*/

import { formatCell } from './address'
import { cellMap } from './edit'
import { effectiveFormat } from './display'
import type { Workbook } from './engine/workbook'
import { valuesSection, writeSheetNote, type DisplayText } from './format'
import type { CellData, Spreadsheet } from './model'
import { formatCellValue } from './number-format'

/** The text each cell shows (its value in its number format), for a spreadsheet and its calculated workbook. */
export function displayText(spreadsheet: Spreadsheet, workbook: Workbook): DisplayText {
	const sheets = new Map<string, Map<string, CellData>>()
	const cellsOf = (sheetId: string) => {
		let cells = sheets.get(sheetId)
		if (!cells) sheets.set(sheetId, (cells = cellMap(spreadsheet, sheetId)))
		return cells
	}
	const cellAt = (sheetId: string, row: number, col: number) => cellsOf(sheetId).get(formatCell({ row, col }))
	return (sheetId, row, col) => formatCellValue(workbook.value(sheetId, row, col), effectiveFormat(cellAt(sheetId, row, col), (r, c) => cellAt(sheetId, r, c)))
}

/** The values section for a spreadsheet, as its workbook calculates it. */
export function sheetValuesSection(spreadsheet: Spreadsheet, workbook: Workbook): string {
	return valuesSection(spreadsheet, displayText(spreadsheet, workbook), (sheetId) => workbook.usedRange(sheetId))
}

/** A spreadsheet note's text with the spreadsheet written into it and its values section made afresh. */
export function writeSheetWithValues(text: string, spreadsheet: Spreadsheet, workbook: Workbook): string {
	return writeSheetNote(text, spreadsheet, sheetValuesSection(spreadsheet, workbook))
}
