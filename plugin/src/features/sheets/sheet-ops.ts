/*
	──────────────────────────────
	   Structural changes, named
	──────────────────────────────
	What a structural change did to one sheet's lines (rows inserted, deleted or moved; rows reordered by a sort or
	"Remove duplicates"), said exactly enough to do it again elsewhere (`op-replay.ts`). The functions that make
	such changes (`structure.ts`) note it on the spreadsheet they return, so the view, handed only the next
	spreadsheet, can tell a structural change from cell edits and carry it beside the note's text
	(`own-changes.ts`).

	→ KEY: a note says which spreadsheet the change was made FROM. Undo and redo hand the view spreadsheets an
	  operation once made; one only counts as that operation when it follows the spreadsheet it was made from
	  (`lineOpBetween`), so undoing an insertion is never taken for the insertion before it.
*/

import { maxCols, maxRows } from './address'
import type { Spreadsheet } from './model'

/** What a structural change did to one sheet's lines. */
export type LineOp =
	/** `count` lines inserted before `at` (count > 0), or `-count` lines deleted from `at` (`insertLines`, `deleteLines`). */
	| { kind: 'lines'; sheet: string; axis: 'row' | 'col'; at: number; count: number }
	/** `count` lines from `at` moved to start at `to`, counted after the move (`moveLines`). */
	| { kind: 'move'; sheet: string; axis: 'row' | 'col'; at: number; count: number; to: number }
	/** Within columns `cols` (inclusive), row `first + i` moved to row `order[i]`, or deleted where that is -1 (`reorderRows`). */
	| { kind: 'rows'; sheet: string; first: number; cols: [number, number]; order: number[] }

/** A structural change as carried beside the note's text (`LiveTextView.ops`). */
export type SheetOp = LineOp & {
	/** Random: names it, and decides between two made at the same moment (the lower wins: `own-changes.ts`). */
	id: string
	/**
	 * The whole spreadsheet it was made from, hashed (`sheetHash`): which state it was made on, for reading a note's
	 * history. Races are settled without it, from Yjs causality and the ids.
	 */
	before: string
}

/** The spreadsheets structural changes made, with what each was made from and how. */
const made = new WeakMap<Spreadsheet, { from: Spreadsheet; op: LineOp }>()

/**
 * Notes that `after` was made from `before` by `op`.
 * @returns `after`
 * @sideeffect remembered (weakly) until `after` is dropped
 */
export function madeBy(after: Spreadsheet, before: Spreadsheet, op: LineOp): Spreadsheet {
	if (after !== before) made.set(after, { from: before, op })
	return after
}

/** The structural change that made `next` from `previous`, or null: another kind of change, or one made from another spreadsheet. */
export function lineOpBetween(previous: Spreadsheet, next: Spreadsheet): LineOp | null {
	const note = made.get(next)
	return note && note.from === previous ? note.op : null
}

/** Lines one change may name: as many as a sheet has. */
const isIndex = (value: unknown, axis: 'row' | 'col'): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < (axis === 'row' ? maxRows : maxCols)

/** Whether a value another device sent is a structural change this version can do again (anything else is left to the text merge). */
export function isSheetOp(value: unknown): value is SheetOp {
	const op = value as Partial<Record<string, unknown>> | null
	if (typeof op !== 'object' || op === null || typeof op.id !== 'string' || typeof op.sheet !== 'string' || typeof op.before !== 'string') return false
	const axis = op.axis === 'row' || op.axis === 'col' ? op.axis : null
	if (op.kind === 'lines') return !!axis && isIndex(op.at, axis) && Number.isInteger(op.count) && op.count !== 0 && Math.abs(op.count as number) <= (axis === 'row' ? maxRows : maxCols)
	if (op.kind === 'move') return !!axis && isIndex(op.at, axis) && isIndex(op.to, axis) && Number.isInteger(op.count) && (op.count as number) > 0 && (op.count as number) <= (axis === 'row' ? maxRows : maxCols)
	if (op.kind !== 'rows' || !isIndex(op.first, 'row') || !Array.isArray(op.cols) || !Array.isArray(op.order)) return false
	const [from, to] = op.cols as unknown[]
	return op.cols.length === 2 && isIndex(from, 'col') && isIndex(to, 'col') && from <= to && op.order.every((row) => row === -1 || isIndex(row, 'row'))
}
