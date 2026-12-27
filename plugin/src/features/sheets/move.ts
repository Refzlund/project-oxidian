/*
	──────────────────────────────
	      Cut and paste: moving
	──────────────────────────────
	Cells cut and pasted move, as in Sheets: what was typed stays exactly as it was (formulas don't
	shift), and every reference to the moved cells, anywhere in the spreadsheet, follows them. What
	was at the destination is replaced, and references to it become `#REF!`.

	→ KEY: a destination cell's comments are not replaced: the cell landing there gets them as well as
	  its own, and where nothing lands a line holding only them stays. A comment is a conversation, not
	  content, so a paste must never detach one.
	→ KEY: the spreadsheet a move makes says which cells it was about (`cellsMoved`), so a text someone else is typing
	  over one of them isn't taken to have stayed where it was (`typing-place.ts`).
*/

import { formatCell, formatRange, inRange, parseCell, type CellPosition, type CellRange } from './address'
import { mergesOf, overlaps, sheetById, withMerges } from './edit'
import { unionComments, type CellComment, type CellData, type Spreadsheet } from './model'
import { qualifyReferences, relocateReferences, rewriteRangeText, withRewrittenRanges, type Relocation } from './relocate'

/** Cells of one sheet, by its id. */
export interface SheetArea {
	sheet: string
	range: CellRange
}

/** The spreadsheets a cut and paste made, with what each was made from and the cells it took and replaced. */
const made = new WeakMap<Spreadsheet, { from: Spreadsheet; areas: readonly SheetArea[] }>()

/**
 * @description The cells the cut and paste that made `next` from `previous` was about: the ones cut, and the ones they
 *   landed on. None where another kind of change made it, or it was made from another spreadsheet.
 */
export function cellsMoved(previous: Spreadsheet, next: Spreadsheet): readonly SheetArea[] {
	const note = made.get(next)
	return note?.from === previous ? note.areas : []
}

/** Moves the cells of `range` on one sheet so its top-left cell lands at `at` on another (or the same) sheet. */
export function moveCells(spreadsheet: Spreadsheet, fromSheetId: string, range: CellRange, toSheetId: string, at: CellPosition): Spreadsheet {
	const from = sheetById(spreadsheet, fromSheetId)
	const to = sheetById(spreadsheet, toSheetId)
	const dRow = at.row - range.start.row
	const dCol = at.col - range.start.col
	if (fromSheetId === toSheetId && dRow === 0 && dCol === 0) return spreadsheet
	const target: CellRange = { start: at, end: { row: range.end.row + dRow, col: range.end.col + dCol } }
	const move: Relocation = { fromSheet: from.name, range, toSheet: to.name, dRow, dCol }
	const nameOf = new Map(spreadsheet.sheets.map((s) => [s.sheet, s.name]))

	const moved: CellData[] = []
	const kept: CellData[] = []
	const destinationComments = new Map<string, CellComment[]>()
	for (const cell of spreadsheet.cells) {
		const position = parseCell(cell.cell)
		if (cell.sheet === fromSheetId && position && inRange(range, position)) {
			moved.push({ ...cell, sheet: toSheetId, cell: formatCell({ row: position.row + dRow, col: position.col + dCol }) })
			continue
		}
		// Replaced by what lands there, all but its comments.
		if (cell.sheet === toSheetId && position && inRange(target, position)) {
			if (cell.comments?.length) destinationComments.set(formatCell(position), cell.comments)
			continue
		}
		kept.push(cell)
	}
	for (const [i, cell] of moved.entries()) {
		const own = destinationComments.get(cell.cell)
		if (!own) continue
		moved[i] = { ...cell, comments: unionComments(own, cell.comments) }
		destinationComments.delete(cell.cell)
	}
	for (const [address, comments] of destinationComments) kept.push({ sheet: toSheetId, cell: address, comments })
	const follow = (cell: CellData, formulaSheet: string, qualify: boolean): CellData => {
		if (!cell.input?.includes('=')) return cell
		let input = relocateReferences(cell.input, formulaSheet, move)
		// A formula moved to another tab keeps pointing at its old tab's cells.
		if (qualify) input = qualifyReferences(input, formulaSheet)
		return input === cell.input ? cell : { ...cell, input }
	}
	const cells = [
		...kept.map((cell) => follow(cell, nameOf.get(cell.sheet) ?? '', false)),
		...moved.map((cell) => follow(cell, from.name, fromSheetId !== toSheetId))
	]

	const fromMerges = mergesOf(from)
	const carried = fromMerges.filter((m) => inRange(range, m.start) && inRange(range, m.end))
	const carriedText = new Set(carried.map(formatRange))
	const sheets = spreadsheet.sheets.map((sheet) => {
		let merges = mergesOf(sheet)
		if (sheet.sheet === fromSheetId) merges = merges.filter((m) => !carriedText.has(formatRange(m)))
		if (sheet.sheet === toSheetId) {
			merges = merges.filter((m) => !overlaps(m, target))
			merges.push(...carried.map((m) => ({ start: { row: m.start.row + dRow, col: m.start.col + dCol }, end: { row: m.end.row + dRow, col: m.end.col + dCol } })))
		}
		return sheet.sheet === fromSheetId || sheet.sheet === toSheetId ? withMerges(sheet, merges) : sheet
	})

	const firstSheet = [...spreadsheet.sheets].sort((a, b) => a.order - b.order)[0]
	const names = spreadsheet.names.map((named) => {
		const next = rewriteRangeText(named.range, (formula) => relocateReferences(formula, firstSheet.name, move))
		// A name over cells the paste replaced points nowhere, as a reference to them does.
		return next === named.range ? named : { ...named, range: next ?? '#REF!' }
	})
	const charts = spreadsheet.charts.map((chart) => {
		let next = withRewrittenRanges(chart, (formula) => relocateReferences(formula, nameOf.get(chart.sheet) ?? '', move))
		const anchor = parseCell(chart.anchor.cell)
		if (chart.sheet === fromSheetId && anchor && inRange(range, anchor)) {
			next = { ...next, sheet: toSheetId, anchor: { ...next.anchor, cell: formatCell({ row: anchor.row + dRow, col: anchor.col + dCol }) } }
		}
		return next
	})
	const after = { ...spreadsheet, cells, sheets, names, charts }
	const areas = [
		{ sheet: fromSheetId, range },
		{ sheet: toSheetId, range: target }
	]
	made.set(after, { from: spreadsheet, areas })
	return after
}
