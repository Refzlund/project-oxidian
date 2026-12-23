/*
	──────────────────────────────
	   Own edits, put where they go
	──────────────────────────────
	Puts right what Yjs merged when another device's structural change met this device's own edits made at the
	same moment (`own-changes.ts` decides which edits, and where their records went). Pure: the note's text and
	spreadsheets in, the spreadsheet to show out.

	→ KEY: the own line comes out of the TEXT, by its exact string, before the spreadsheet is read. The change's
	  author may have a line for the same cell beside it, and the parser keeps whichever comes first
	  (`parseSheet`), so what is left there once the own line is out is the author's, whichever came first. A twin
	  of the own line left there is the author's too, and stays.
	→ KEY: never written beside another record. An edit goes where its record went only when that cell holds what
	  the author's change put there (nobody else wrote it since); otherwise, or when its record was deleted, it
	  ends (`placeMoves` → `lost`) and the person is told, as for a draft (`line-shift.ts`).
	→ KEY: an own line not found where it was put, with another line there for its place, was written over by
	  someone who had it beside the wrong record (the change's author got it late, and typed over it, or put its
	  own value back there: `withOwnPassedOver` in format.ts). The edit still goes where its record went, and its
	  old place keeps what was written there. With no line left there, someone cleared it: the edit ends, and the
	  person is told (`CellMove.cleared`), rather than come back unasked.
*/

import { hasSheet } from './edit'
import { cellRecordKey, lineKey, parseSheet, readSheetNote } from './format'
import type { CellData, Spreadsheet } from './model'
import { sameCell } from './op-replay'

/** One cell's own edits, to follow their record to where another device's change took it. */
export interface CellMove {
	sheet: string
	/** Where the edits were made. */
	from: string
	/** The line of the last of them sent, in the note's text there (null: none sent, or it cleared the cell). */
	line: string | null
	/** Where the record is now (null: deleted, or the rows it was on undone). */
	to: string | null
	/** What to write there. */
	value: CellData | null
	/** What the change's author has there, unless someone else wrote to it since. */
	expected: CellData | null
	/**
	 * This device's earlier edits of the record that the change's author hadn't received either, as `value` is: one of
	 * them found there is this device's own, not someone else's (its undo restores what it had: `own-changes.ts`).
	 */
	mine?: (CellData | null)[]
	/**
	 * Written even where it already is: its line was taken out with this device's undone change, or the line the
	 * loser's undo put back now hides it or replaced it (`own-changes.ts`).
	 */
	again?: boolean
	/**
	 * Where its line is in the text, when not at `from`: a later change whose author had the line moved it there with
	 * every other line (`own-changes.ts`).
	 */
	lineAt?: string
	/**
	 * Copies of the line this edit left when it last moved, which a structural change whose author had that line but
	 * not the move put where it took it (`own-changes.ts`): taken out with the edit's own line.
	 */
	copies?: { at: string; line: string }[]
	/** Ended (`to` null) because someone cleared its line where it was, before it moved (see the section note). */
	cleared?: boolean
	/** Ended (`to` null) because it was in a row or column this device's undone change added: it has nowhere to go back to. */
	undone?: boolean
}

/**
 * This device's own structural changes, taken out of the text: they lost a race to another device's made at the same
 * moment (`own-changes.ts`), and are done again after it, or stay undone.
 */
export interface Undo {
	/** Each record they wrote: this device's line for it in the text (null: none to take out, or they removed it). */
	mine: ReadonlyMap<string, string | null>
	/** What goes back for a record where no line is left: as the winning change made it from the same start, by record. */
	restore: ReadonlyMap<string, string>
}

/**
 * The note's spreadsheet with this device's own lines taken out of its text: those of `moves` (each by its exact
 * string, where it was put), then those `undo` names, putting the winner's line back where no line is left.
 * @returns the spreadsheet, and the moves whose line someone cleared (see the section note; those whose line was
 *   written over still move)
 */
export function withoutOwnLines(text: string, moves: readonly CellMove[], undo: Undo | null): { spreadsheet: Spreadsheet; cleared: CellMove[] } {
	const block = readSheetNote(text).block
	if (!block) return { spreadsheet: readSheetNote(text).spreadsheet, cleared: [] }
	const lines = block.source.split('\n').map((line) => ({ line, key: lineKey(line), gone: false }))
	const byKey = new Map<string, typeof lines>()
	for (const entry of lines) if (entry.key) byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry])
	/** Takes one line for `key` reading exactly `line` out; false when there is none. */
	const take = (key: string, line: string): boolean => {
		const found = byKey.get(key)?.find((entry) => !entry.gone && entry.line.trim() === line)
		if (found) found.gone = true
		return !!found
	}

	const cleared: CellMove[] = []
	for (const move of moves) {
		const key = cellRecordKey(move.sheet, move.lineAt ?? move.from)
		if (move.line && !take(key, move.line) && !byKey.get(key)?.some((entry) => !entry.gone)) cleared.push(move)
		for (const copy of move.copies ?? []) take(cellRecordKey(move.sheet, copy.at), copy.line)
	}
	for (const [key, line] of undo?.mine ?? []) {
		if (line) take(key, line)
		const restored = undo!.restore.get(key)
		// → NOTE: parsing keeps a record's FIRST line and this one goes last, so a line left would win anyway; checking
		//   says so here instead of resting on that order (and no test can tell the two apart).
		if (!restored || byKey.get(key)?.some((entry) => !entry.gone)) continue
		const entry = { line: restored, key, gone: false }
		lines.push(entry)
		byKey.set(key, [entry])
	}
	const source = lines.flatMap((entry) => (entry.gone ? [] : [entry.line])).join('\n')
	return { spreadsheet: parseSheet(source), cleared }
}

/**
 * Writes own edits where their records went (see the section note). First every one is taken from where it was
 * made (that cell gets what `theirs`, the text's spreadsheet without the own lines, has there), so a move's
 * target may be another's starting place.
 * @param next - what the view is about to show: `theirs`, with the view's unsent changes merged in
 * @returns what to show, and the moves written (or already there) and those that ended
 */
export function placeMoves(next: Spreadsheet, theirs: Spreadsheet, moves: readonly CellMove[]): { spreadsheet: Spreadsheet; moved: CellMove[]; lost: CellMove[] } {
	// → GOTCHA: a tab deleted here or elsewhere meanwhile takes no cell, neither theirs nor ours: a cell on no tab stops the
	//   workbook, and the arrival with it.
	const there = (move: CellMove) => hasSheet(next, move.sheet)
	let out = next
	for (const move of moves.filter(there)) out = withCell(out, move.sheet, move.from, cellAt(theirs, move.sheet, move.from))
	const moved: CellMove[] = []
	const lost: CellMove[] = []
	for (const move of moves) {
		const now = move.to === null ? undefined : cellAt(out, move.sheet, move.to)
		if (move.to === null || !there(move)) lost.push(move)
		else if (sameCell(now, move.value)) moved.push(move)
		else if (!sameCell(now, move.expected) && !move.mine?.some((mine) => sameCell(now, mine))) lost.push(move)
		else {
			out = withCell(out, move.sheet, move.to, move.value)
			moved.push(move)
		}
	}
	return { spreadsheet: out, moved, lost }
}

/** The cell at `address` on `sheet`. */
const cellAt = (spreadsheet: Spreadsheet, sheet: string, address: string): CellData | undefined => spreadsheet.cells.find((c) => c.sheet === sheet && c.cell === address)

/** `spreadsheet` with the cell at `address` on `sheet` replaced by `cell` (none: removed); the same spreadsheet when it already says that. */
function withCell(spreadsheet: Spreadsheet, sheet: string, address: string, cell: CellData | null | undefined): Spreadsheet {
	if (sameCell(cellAt(spreadsheet, sheet, address), cell)) return spreadsheet
	const cells = spreadsheet.cells.filter((c) => !(c.sheet === sheet && c.cell === address))
	if (cell) cells.push({ ...cell, sheet, cell: address })
	return { ...spreadsheet, cells }
}
