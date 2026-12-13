/*
	──────────────────────────────
	   Writing a spreadsheet note
	──────────────────────────────
	What a cell shows, and a spreadsheet note's text with its values section written afresh, from a
	calculated workbook: shared by the sheet view, embeds edited in place and blocks turned into tables.

	→ KEY: a cell whose maths answer is still being worked out is written `#N/A`, as CSV and xlsx write
	  it: what is written stays when the answer arrives, and `#BUSY!` would claim it still waits.
*/

import { formatCell } from './address'
import { cellMap } from './edit'
import { effectiveFormat, shownValue } from './display'
import { keptAsText as isKeptAsText } from './engine/input'
import type { Workbook } from './engine/workbook'
import { valuesSection, writeSheetNote, type DisplayText } from './format'
import { isBusy, type CellData, type Spreadsheet } from './model'

/** The text each cell shows (its value in its number format, typed maths as written; `#N/A` while it waits for an answer), for a spreadsheet and its calculated workbook. */
export function displayText(spreadsheet: Spreadsheet, workbook: Workbook): DisplayText {
	const sheets = new Map<string, Map<string, CellData>>()
	const cellsOf = (sheetId: string) => {
		let cells = sheets.get(sheetId)
		if (!cells) sheets.set(sheetId, (cells = cellMap(spreadsheet, sheetId)))
		return cells
	}
	const cellAt = (sheetId: string, row: number, col: number) => cellsOf(sheetId).get(formatCell({ row, col }))
	return (sheetId, row, col) => {
		const value = workbook.value(sheetId, row, col)
		if (isBusy(value)) return '#N/A'
		const cell = cellAt(sheetId, row, col)
		return shownValue(cell?.input, value, effectiveFormat(cell, (r, c) => cellAt(sheetId, r, c))).text
	}
}

/** The values section for a spreadsheet, as its workbook calculates it. */
export function sheetValuesSection(spreadsheet: Spreadsheet, workbook: Workbook): string {
	// (A cell kept as text, a quote from a PDF among them, is written escaped as words: `escapeTextCell`.)
	const inputs = new Map<string, Map<string, CellData>>()
	const keptAsText = (sheetId: string, row: number, col: number) => {
		let cells = inputs.get(sheetId)
		if (!cells) inputs.set(sheetId, (cells = cellMap(spreadsheet, sheetId)))
		return isKeptAsText(cells.get(formatCell({ row, col }))?.input)
	}
	return valuesSection(spreadsheet, displayText(spreadsheet, workbook), (sheetId) => workbook.usedRange(sheetId), { keptAsText })
}

/** A spreadsheet note's text with the spreadsheet written into it and its values section made afresh. */
export function writeSheetWithValues(text: string, spreadsheet: Spreadsheet, workbook: Workbook): string {
	return writeSheetNote(text, spreadsheet, sheetValuesSection(spreadsheet, workbook))
}
