/*
	──────────────────────────────
	  Own changes, beside the text
	──────────────────────────────
	While a spreadsheet is bound live, this device's changes go into the note's text as whole lines, and its
	structural changes (`sheet-ops.ts`) also go beside the text (`LiveTextView.ops`). This keeps what is needed when
	another device's structural change arrives that was made at the same moment as some of them: which cell edits
	were this device's own, which send carried them, and what they replaced; and its own structural changes.

	→ KEY: an edit's author puts it right, nobody else. Yjs merges the two line sets before any view code runs, and
	  only the device that made an edit knows which line is its own, which cell it was typed in and what it
	  replaced. So each device moves ITS OWN recent edits through an arriving change whose author hadn't received
	  them (`ArrivedOp.unseen`, Yjs causality), to where their record went (`op-rebase.ts`), and never touches anyone
	  else's cells. The change's author does nothing: the edit's line arrives later, moved.
	→ KEY: only edits the author hadn't received move. One it had was moved along with everything else, and moving
	  it again could take out a twin line the change put at its old place.
	→ KEY: two structural changes to one sheet at the same moment: the lower id wins. The loser's device undoes its
	  own, putting back the winner's result where only its own lines were (`Undo`), so both end with the winner's
	  sheet and the loser is told. That needs the loser to have started from the very spreadsheet the winner did
	  (`SheetOp.before`) and only one own change in the race; otherwise the sheet is left as the texts merged (as
	  before any of this) and the loser is told to check it.
	→ GOTCHA: what is merged as text alone, as before: a note in several segments; a device of an older version on
	  either side; an arriving change some of whose author's earlier ones never arrived (`gap`); an edit older than
	  the last `maxEdits`, or one of more than `maxChanged` cells changed at once; a sort of more than
	  `maxCarriedRows` rows; undo or redo of a structural change (its cells are kept as edits); with three devices,
	  an edit raced by two structural changes made at the same moment (it may follow the one undone later); and a
	  change made by someone who had already received an edit misplaced by an earlier race but not its move (the
	  copy they moved stays).
	→ NOTE: a draft (a cell being typed in, not committed) still follows rule v5 (`line-shift.ts`) when a change
	  arrives, with or without these.
*/

import { cellLine, cellRecordKey, readSheetNote } from './format'
import type { CellData, Spreadsheet } from './model'
import { placeMoves, withoutOwnLines, type CellMove, type Undo } from './op-rebase'
import { linesByRecord, movedAddress, movedCell, replayOp, sameCell, sheetHash } from './op-replay'
import { isSheetOp, lineOpBetween, type LineOp, type SheetOp } from './sheet-ops'
import type { LiveArrival } from '../../shared/live-view'

/** Own cell edits kept (the oldest go first). */
const maxEdits = 200
/** A change of more cells than this at once (a paste, a fill) isn't kept as edits. */
const maxChanged = 200
/** A sort (or "Remove duplicates") of more rows than this isn't carried: its row map would make the entry big. */
const maxCarriedRows = 1000
/** Own structural changes kept, to tell one raced by another device's. */
const maxOps = 20
/** Past this many sends, an edit's send has reached everyone who will ever race it (as the binding counts: `KEPT_SENDS`). */
const keptSends = 200

/** One own edit of a cell. */
interface OwnEdit {
	/** The cell as it was made (null: cleared), and its line in the text (null: none). */
	value: CellData | null
	line: string | null
	/** The cell before: what someone who hadn't received this edit still has there. */
	original: CellData | null
	/** The send that carried it (`sent`), or null while not sent. */
	send: number | null
	/** For keeping the latest `maxEdits`. */
	order: number
}

/** One cell's own edits, oldest first. */
interface OwnCell {
	sheet: string
	at: string
	edits: OwnEdit[]
}

/** One own structural change. */
interface OwnOp {
	op: SheetOp
	/** The spreadsheet it was made from, and what it made. */
	before: Spreadsheet
	after: Spreadsheet
	send: number | null
}

/** What arriving structural changes need done to what the view shows (`OwnChanges.arrived`). */
export interface Fix {
	/** The note's spreadsheet with this device's own lines taken out (and an undone change's put back). */
	theirs: Spreadsheet
	/** Own edits to put where their records went. */
	moves: CellMove[]
	/** What to tell the person besides (a change undone, a sheet to check). */
	notices: string[]
}

/** A new random id. */
const newId = () => Math.random().toString(36).slice(2, 12)

/** The key of a cell's own edits. */
const cellKeyOf = (sheet: string, at: string) => `${sheet}!${at}`

/** "rows" or "columns": what a change moved. */
const linesOf = (op: LineOp) => (op.kind === 'rows' || op.axis === 'row' ? 'rows' : 'columns')

/** This device's recent changes to one live spreadsheet, and what another device's structural change does to them. */
export class OwnChanges {
	/** What the next change is made from: the spreadsheet as the view last had it. */
	#known: Spreadsheet | null = null
	/** Own cell edits, by `cellKeyOf`. */
	#cells = new Map<string, OwnCell>()
	#order = 0
	#ops: OwnOp[] = []
	/** Structural changes made here, waiting to go out (`take`). */
	#outbox: SheetOp[] = []
	/** Sends so far (`sent`). */
	#sends = 0

	/** Bound live (or let go): nothing from before is kept, and the next change is made from `spreadsheet`. */
	reset(spreadsheet: Spreadsheet | null): void {
		this.#known = spreadsheet
		this.#cells.clear()
		this.#ops = []
		this.#outbox = []
		this.#sends = 0
	}

	/** The view shows `spreadsheet`, read or merged in from elsewhere: the next change is made from it. */
	seen(spreadsheet: Spreadsheet): void {
		this.#known = spreadsheet
	}

	/**
	 * A change made here, from what the view last had to `next`: a structural change goes out beside the text,
	 * and the cells any other change edited are kept.
	 */
	changed(next: Spreadsheet): void {
		const previous = this.#known
		this.#known = next
		if (!previous || previous === next) return
		const op = lineOpBetween(previous, next)
		if (op) this.#madeOp(previous, next, op)
		else this.#madeEdits(previous, next)
	}

	/** The structural changes made since last asked, to go out beside the text (`LiveTextView.ops`). */
	take(): SheetOp[] {
		return this.#outbox.splice(0)
	}

	/** The view's text was sent: every change made since went with this send. */
	sent(): void {
		this.#sends++
		for (const cell of this.#cells.values()) for (const edit of cell.edits) edit.send ??= this.#sends
		for (const own of this.#ops) own.send ??= this.#sends
		// (Sent long enough ago, no change can still race them: `keptSends`.)
		const stale = this.#sends - keptSends
		for (const [key, cell] of this.#cells) if (cell.edits.every((edit) => edit.send !== null && edit.send <= stale)) this.#cells.delete(key)
		this.#ops = this.#ops.filter((own) => own.send === null || own.send > stale)
	}

	/**
	 * Other devices' structural changes arrived with `text` (oldest first): which own edits follow their records,
	 * and whether an own change made at the same moment is undone (see the section note).
	 * @returns what to do, or null when none of it touches anything of this device's
	 * @sideeffect forgets own edits that can no longer be told apart, and an own change undone
	 */
	arrived(arrivals: readonly LiveArrival[], text: string): Fix | null {
		const read = readSheetNote(text).spreadsheet
		const moves = new Map<string, CellMove>()
		const notices: string[] = []
		let undo: Undo | null = null
		for (const { op, unseen, gap } of arrivals) {
			if (!isSheetOp(op) || !read.sheets.some((s) => s.sheet === op.sheet)) continue
			const rivals = this.#ops.filter((own) => own.op.sheet === op.sheet && this.#raced(own.send, unseen))
			if (rivals.length) {
				// Ours has the lower id: its author undoes theirs, so nothing here follows it.
				if (rivals.some((own) => own.op.id < op.id)) continue
				undo = this.#lost(op, rivals, read, moves, notices) ?? undo
				continue
			}
			// What its author's missing changes did is unknown: own edits on the sheet are left as merged.
			if (gap) {
				this.#forgetSheet(op.sheet, moves)
				continue
			}
			for (const [key, cell] of this.#cells) {
				if (cell.sheet === op.sheet) this.#follow(key, cell, op, unseen, read, moves)
			}
		}
		const wanted = [...moves.values()].filter((move) => move.to !== move.from || !sameCell(move.value, this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits.at(-1)?.value))
		if (!wanted.length && !undo && !notices.length) return null
		const { spreadsheet, moves: found } = withoutOwnLines(text, wanted, undo)
		// Not found where they were put: rewritten by someone who had them, so they are no longer this device's to move.
		for (const move of wanted) if (!found.includes(move)) this.#cells.delete(cellKeyOf(move.sheet, move.from))
		if (!found.length && !undo && !notices.length) return null
		return { theirs: spreadsheet, moves: found, notices }
	}

	/**
	 * Writes a fix's moves into what the view is about to show (`placeMoves`), and keeps the moved edits as own edits
	 * at their new places, to go out with the next send.
	 * @param next - what the view would show: `fix.theirs`, with its unsent changes merged in
	 * @returns what to show, and what to tell the person
	 */
	place(fix: Fix, next: Spreadsheet): { spreadsheet: Spreadsheet; notices: string[] } {
		const done = placeMoves(next, fix.theirs, fix.moves)
		for (const move of [...done.moved, ...done.lost]) this.#cells.delete(cellKeyOf(move.sheet, move.from))
		for (const move of done.moved) this.#record(move.sheet, move.to!, move.expected, move.value)
		const notices = [...fix.notices]
		for (const move of done.lost) {
			const typed = move.value?.input
			if (!typed) continue
			if (move.undone) notices.push(`Your text in ${move.from} went with your undone change, so it wasn't saved: ${typed}`)
			else if (move.to === null) notices.push(`The row or column of ${move.from} was deleted elsewhere at the same moment, so your text wasn't saved: ${typed}`)
			else notices.push(`${move.to} was changed elsewhere at the same moment, so your text for it wasn't saved: ${typed}`)
		}
		return { spreadsheet: done.spreadsheet, notices }
	}

	/** Whether a send (null: not sent yet) is among the latest `unseen` the arriving change's author hadn't received. */
	#raced(send: number | null, unseen: number): boolean {
		return send === null || send > this.#sends - unseen
	}

	/**
	 * One cell's own edits, through one arriving change: followed to where it took their record when its author
	 * hadn't received them, else (moved along with everything else) forgotten if it moved them.
	 */
	#follow(key: string, cell: OwnCell, op: LineOp, unseen: number, read: Spreadsheet, moves: Map<string, CellMove>): void {
		const first = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
		const started = moves.get(key)
		if (first === -1) {
			// Its author had them; after an earlier change that hadn't, where their line went can't be told.
			const last = cell.edits.at(-1)!.value
			const moved = movedCell(read, last ?? { sheet: cell.sheet, cell: cell.at }, op)
			if (started || moved?.cell !== cell.at || (last && !sameCell(moved, last))) {
				this.#cells.delete(key)
				moves.delete(key)
			}
			return
		}
		// The line in the text is the last raced edit sent (an earlier one's the author had moved with the rest).
		const sent = lastSent(cell.edits.slice(first))
		const move = started ?? { sheet: cell.sheet, from: cell.at, line: sent?.line ?? null, to: cell.at, value: cell.edits.at(-1)!.value, expected: cell.edits[first].original }
		moves.set(key, followed(move, op, read))
	}

	/**
	 * An arriving change raced own ones on its sheet and won: undoes ours when it can be done exactly (see the
	 * section note), its sheet's own edits since going with it; else tells the person to check the sheet.
	 * @returns the undo, or null when it can't be done
	 */
	#lost(op: SheetOp, rivals: OwnOp[], read: Spreadsheet, moves: Map<string, CellMove>, notices: string[]): Undo | null {
		const own = rivals[0]
		const name = read.sheets.find((s) => s.sheet === op.sheet)!.name
		this.#ops = this.#ops.filter((o) => !rivals.includes(o))
		if (rivals.length > 1 || own.send === null || own.op.before !== op.before) {
			this.#forgetSheet(op.sheet, moves)
			notices.push(`Someone changed the ${linesOf(op)} of ${name} at the same moment as you: check that its cells are where they should be.`)
			return null
		}
		const before = linesByRecord(own.before)
		const after = linesByRecord(own.after)
		const mine = new Map<string, string | null>()
		for (const key of new Set([...before.keys(), ...after.keys()])) if (before.get(key) !== after.get(key)) mine.set(key, after.get(key) ?? null)
		// Own edits on the sheet since were made on the rows as ours left them: they go too, and their lines with them.
		for (const [key, cell] of this.#cells) {
			if (cell.sheet !== op.sheet) continue
			const sent = lastSent(cell.edits)
			moves.set(key, { sheet: cell.sheet, from: cell.at, line: sent?.line ?? null, to: null, value: cell.edits.at(-1)!.value, expected: null, undone: true })
			// Its sent line is taken out as a move (it replaced ours' there); the winner's goes back where nothing is left.
			const record = cellRecordKey(cell.sheet, cell.at)
			if (sent || !mine.has(record)) mine.set(record, null)
		}
		notices.push(`Someone changed the ${linesOf(op)} of ${name} at the same moment, so your change to its ${linesOf(own.op)} was undone.`)
		return { mine, restore: linesByRecord(replayOp(own.before, op)) }
	}

	/** Own edits on a sheet that can no longer be told apart: forgotten, and not moved. */
	#forgetSheet(sheet: string, moves?: Map<string, CellMove>): void {
		for (const [key, cell] of this.#cells) {
			if (cell.sheet !== sheet) continue
			this.#cells.delete(key)
			moves?.delete(key)
		}
	}

	/** An own structural change: it goes out beside the text (see the section note). */
	#madeOp(previous: Spreadsheet, next: Spreadsheet, op: LineOp): void {
		// Its lines were rewritten with it: own edits on its sheet can no longer be told apart.
		this.#forgetSheet(op.sheet)
		if (op.kind === 'rows' && op.order.length > maxCarriedRows) return
		const carried: SheetOp = { ...op, id: newId(), before: sheetHash(previous) }
		this.#outbox.push(carried)
		this.#ops.push({ op: carried, before: previous, after: next, send: null })
		if (this.#ops.length > maxOps) this.#ops.shift()
	}

	/** Any other change: the cells it edited are kept as own edits (none when it edited more than `maxChanged`). */
	#madeEdits(previous: Spreadsheet, next: Spreadsheet): void {
		// (Edits keep every other cell as the same object, mostly in the same place: only what lies between the
		// common start and end of the two lists is compared cell by cell.)
		const [before, after] = differing(previous.cells, next.cells)
		const was = new Map(before.map((cell) => [cellKeyOf(cell.sheet, cell.cell), cell]))
		const changes: { sheet: string; at: string; original: CellData | null; value: CellData | null }[] = []
		for (const cell of after) {
			const key = cellKeyOf(cell.sheet, cell.cell)
			const old = was.get(key)
			was.delete(key)
			if (old !== cell && !sameCell(old, cell)) changes.push({ sheet: cell.sheet, at: cell.cell, original: old ?? null, value: cell })
		}
		for (const old of was.values()) if (cellLine(old)) changes.push({ sheet: old.sheet, at: old.cell, original: old, value: null })
		if (changes.length > maxChanged) return
		for (const change of changes) this.#record(change.sheet, change.at, change.original, change.value)
	}

	/** Keeps one own edit (not sent yet), forgetting the oldest past `maxEdits`. */
	#record(sheet: string, at: string, original: CellData | null, value: CellData | null): void {
		const written = (cell: CellData | null) => (cell && cellLine(cell) ? cell : null)
		const edit: OwnEdit = { value: written(value), line: value ? cellLine(value) : null, original: written(original), send: null, order: this.#order++ }
		const key = cellKeyOf(sheet, at)
		const cell = this.#cells.get(key) ?? { sheet, at, edits: [] }
		cell.edits.push(edit)
		this.#cells.set(key, cell)
		const all = [...this.#cells.values()].flatMap((c) => c.edits)
		if (all.length <= maxEdits) return
		const oldest = all.sort((a, b) => a.order - b.order)[all.length - maxEdits - 1].order
		for (const [k, c] of this.#cells) {
			c.edits = c.edits.filter((e) => e.order > oldest)
			if (!c.edits.length) this.#cells.delete(k)
		}
	}
}

/** Two lists without their common start and end (the same objects in the same places). */
function differing<T>(a: readonly T[], b: readonly T[]): [readonly T[], readonly T[]] {
	let start = 0
	while (start < a.length && start < b.length && a[start] === b[start]) start++
	let end = 0
	while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
	return [a.slice(start, a.length - end), b.slice(start, b.length - end)]
}

/** The last of some edits that was sent: its line is the one in the text. */
const lastSent = (edits: readonly OwnEdit[]): OwnEdit | undefined => [...edits].reverse().find((edit) => edit.send !== null)

/**
 * A move carried one change further: to where `op` took its record, its value and what's expected there rewritten
 * by it. A record `op` deleted keeps the value as it was, for the notice that names it.
 */
function followed(move: CellMove, op: LineOp, read: Spreadsheet): CellMove {
	if (move.to === null) return move
	const from = move.to
	const to = movedAddress(read, move.sheet, from, op)
	if (to === null) return { ...move, to }
	const moved = (cell: CellData | null) => (cell ? movedCell(read, { ...cell, sheet: move.sheet, cell: from }, op) : null)
	return { ...move, to, value: moved(move.value), expected: moved(move.expected) }
}
