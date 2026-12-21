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
	→ KEY: the spreadsheet a move makes says so (`cellsMoveBetween`), so an undo or redo of it takes the cells
	  changed elsewhere since through it, as through a structural change (`SheetSession.#travel`).
*/

import { formatCell, formatRange, inRange, parseCell, type CellPosition, type CellRange } from './address'
import { mergesOf, overlaps, sheetById, withMerges } from './edit'
import { unionComments, type CellComment, type CellData, type Spreadsheet } from './model'
import { landedRange, qualifyReferences, relocateReferences, rewriteRangeText, withRewrittenRanges, type Relocation } from './relocate'

/**
 * A cut and paste, said exactly enough to take one cell through it again (`movedCell`, op-replay.ts): the cells of
 * `range` on sheet `from` moved so its top-left cell lands at `at` on sheet `to` (`moveCells`).
 * → NOTE: never carried beside the note's text, as a structural change is (`sheet-ops.ts`): a cut has no op and no
 *   gate there, so a formula typed elsewhere at the same moment as its undo or redo goes through the text merge as
 *   typed (open item O-cut-live). Nor does an undo or redo of it take cells through it now (op-replay.ts's NOTE).
 */
export interface CellsMove {
	kind: 'cells'
	/** The sheet the cells were cut from, by id. */
	from: string
	/** The cells cut. */
	range: CellRange
	/** The sheet they were pasted on, by id: `from` again for a paste on the same sheet. */
	to: string
	/** Where the range's top-left cell landed. */
	at: CellPosition
}

/** The spreadsheets a cut and paste made, with what each was made from and how (`cellsMoveBetween`). */
const made = new WeakMap<Spreadsheet, { from: Spreadsheet; move: CellsMove }>()

/**
 * @description The cut and paste that made `next` from `previous` (`moveCells`), or null: another kind of change, or one
 * made from another spreadsheet (as `lineOpBetween` tells a structural change).
 */
export function cellsMoveBetween(previous: Spreadsheet, next: Spreadsheet): CellsMove | null {
	const note = made.get(next)
	return note && note.from === previous ? note.move : null
}

/**
 * @description The move that takes back what `move` moved: from where its cells landed to where they were, an undo of
 * it. What the paste replaced comes back with the undo's step, never from a move.
 */
export function inverseMove(move: CellsMove): CellsMove {
	return { kind: 'cells', from: move.to, range: landedRange(relocationOf(move)), to: move.from, at: move.range.start }
}

/**
 * @description Where `move` takes the place `address` on sheet `sheet`: among the moved cells, shifted with them; null
 * where the paste replaces what is there; else where it is.
 */
export function placeThrough(move: CellsMove, sheet: string, address: string): { sheet: string; cell: string } | null {
	const position = parseCell(address)
	if (!position) return { sheet, cell: address }
	const shift = relocationOf(move)
	if (sheet === move.from && inRange(move.range, position)) return { sheet: move.to, cell: formatCell({ row: position.row + shift.dRow, col: position.col + shift.dCol }) }
	return sheet === move.to && inRange(landedRange(shift), position) ? null : { sheet, cell: address }
}

/**
 * @description What `move` does to references (`relocateReferences`).
 * @param names - each sheet's name by its id (default: the ids themselves, where only the cells' places matter)
 */
export function relocationOf(move: CellsMove, names: ReadonlyMap<string, string> = new Map()): Relocation {
	const { range, at } = move
	return { fromSheet: names.get(move.from) ?? move.from, range, toSheet: names.get(move.to) ?? move.to, dRow: at.row - range.start.row, dCol: at.col - range.start.col }
}

/** Moves the cells of `range` on one sheet so its top-left cell lands at `at` on another (or the same) sheet. */
export function moveCells(spreadsheet: Spreadsheet, fromSheetId: string, range: CellRange, toSheetId: string, at: CellPosition): Spreadsheet {
	const from = sheetById(spreadsheet, fromSheetId)
	const to = sheetById(spreadsheet, toSheetId)
	const nameOf = new Map(spreadsheet.sheets.map((s) => [s.sheet, s.name]))
	const cut: CellsMove = { kind: 'cells', from: fromSheetId, range, to: toSheetId, at }
	const move = relocationOf(cut, nameOf)
	const { dRow, dCol } = move
	if (fromSheetId === toSheetId && dRow === 0 && dCol === 0) return spreadsheet
	const target = landedRange(move)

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
	made.set(after, { from: spreadsheet, move: cut })
	return after
}
