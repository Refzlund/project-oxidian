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
	/**
	 * Done again by a device whose change lost a race, after the winner's (`own-changes.ts`): on what it had then,
	 * which may hold the winner's edits made at the same moment as the change it lost with.
	 */
	redo?: true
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

/**
 * A device's answer to a race its structural change lost (`own-changes.ts`), carried beside the text like a change:
 * its changes taken out of the text and done again where they could be. The winner holds what arrived until it
 * comes, so the two never both rewrite the raced lines.
 */
export type RaceAnswer = {
	kind: 'answer'
	/** Random, as a change's: entries are told apart by it. */
	id: string
	/** The winner's change it gave way to. */
	to: string
}

/** Whether a value another device sent is its answer to a race (`RaceAnswer`). */
export function isRaceAnswer(value: unknown): value is RaceAnswer {
	const answer = value as Partial<Record<string, unknown>> | null
	return typeof answer === 'object' && answer !== null && answer.kind === 'answer' && typeof answer.id === 'string' && typeof answer.to === 'string'
}

/**
 * Lines whose values lost, carried beside the text like a change: two people wrote one cell at the same moment, and
 * the device that sends this took the other's line out (one the parser read second: `writtenLive`) or wrote its own
 * over it (`mergeSheets`, which keeps this device's). Each line's author, whose own edit it is, tells the person;
 * everyone else passes it over (`OwnChanges.lostOwn`).
 * → GOTCHA: one entry per send, however many lines. The live-ops array keeps a device's last ten entries, pruned in
 *   the same transaction (`KEPT_OWN`, `live-text.ts`): sixteen entries for a race's leftover lines once pushed out
 *   the race's answer, sent in the same send, before anyone saw it.
 */
export type LostLine = {
	kind: 'lost'
	/** The lines as the text had them. */
	lines: string[]
}

/** Whether a value another device sent names lines that lost (`LostLine`). */
export function isLostLine(value: unknown): value is LostLine {
	const lost = value as Partial<Record<string, unknown>> | null
	return typeof lost === 'object' && lost !== null && lost.kind === 'lost' && Array.isArray(lost.lines) && lost.lines.every((line) => typeof line === 'string')
}
