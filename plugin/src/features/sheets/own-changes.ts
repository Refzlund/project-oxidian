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
	  it again could take out a twin line the change put at its old place. But its LINE moved too: an edit already
	  moving (begun by an earlier change in the batch, or done again by a race's loser) looks for its line where
	  the change put it (`carriedAlong`), not where it was.
	→ KEY: an edit moved to where its record went leaves its old line behind for whoever hadn't the move. A device
	  that had that line, but not the move, and made a structural change, moved a copy of it (its own line now) with
	  every other: the edit's author takes that copy out too (`Left`), or the value shows twice.
	→ KEY: own edits follow this device's own structural changes as they are made (`#carryOwn`), so each is always
	  known where the text has it now. Undo and redo over a structural change are one too (its inverse, or it again:
	  `SheetSession.#travel` tells it so), carried and sent like any.
	→ KEY: with the others present that take part, a structural change is agreed first (`barrier.ts`): every one
	  of them sent all it had before it is made and holds what it types until it arrives, so no edit of theirs
	  races it. Each device then moves only its own edits not sent yet, through its own change (`#carryOwn`) or one
	  arriving (none of the others' edits is unseen). Everything below is the fallback: a device that was offline,
	  didn't answer in time or let go at once while holding (`barrier.ts`'s GOTCHAs), one of an earlier version, or a change
	  made with nobody present.
	→ KEY: two structural changes at the same moment: BOTH apply. On any two sheets, not just one: a change rewrites
	  the formulas on other sheets that read the lines it moved. Which one adjusts is decided the same way on both
	  devices, once per race: the first own change the other's raced, against the first of the other author's that
	  raced it (`#races`), the lower id winning.
	  The loser's device:
	  - takes its own changes' lines out of the text, putting back what the winner's left where only its own lines
	    were (`Undo`);
	  - does its own again after the winner's (`transformRuns`), as new changes marked `redo`;
	  - answers (`RaceAnswer`).
	  Its edits the winner hadn't received go where their records went. Where there is no exact way (a sort racing a
	  sort over the same cells), its changes stay undone, it is told so, and its edits are carried back through them
	  and on through the winner's. Only an edit in a row or column its undone change added has nowhere to go: it
	  ends, with a notice.
	→ KEY: the winner's device decides first (`wins`) and holds what arrives until the answer comes (the view's
	  `#held`), so the two never both rewrite the raced lines. Its own edits then follow the loser's redo for
	  everything the FIRST change hadn't received (`#won`), so one the redo deleted is told of. Its edits that the
	  loser's undo hid or put back over are written again (`#reassert`).
	→ GOTCHA: what is merged as text alone, as before:
	  - a note in several segments, or a device of an older version on either side;
	  - an arriving change some of whose author's earlier ones never arrived, or whose author's state vector was cut
	    and left this device out (`gap`);
	  - an edit older than the last `maxEdits`, or one of more than `maxChanged` cells changed at once;
	  - a sort of more than `maxCarriedRows` rows;
	→ GOTCHA: also not worked out:
	  - With three devices, an edit raced by two structural changes made at the same moment may follow the one done
	    again later. A second race on a sheet in the batch that settled a first only says to check that sheet.
	  - A winner whose loser never answers stops waiting after `maxAnswerWait` (the view), and shows the text merged
	    as it is. That loser went away between its change going out and ours arriving.
	  - A structural change made here while holding what arrived (a race won, its answer not in yet) is made on
	    what this device showed, without the loser's change: at the others it can land a line off, and an edit can
	    end beside the wrong record or twice.
	  The stepped probe with nobody present (`LIVE_PROBE_BARRIER=0`, `view.test.ts`) finds these, most of them with
	  three people; its fallback slice pins the ones it meets with two.
	→ KEY: a formula this device typed that an arriving change's author never had never went through that change: its
	  references follow the cells they read, not shifted with its row as the change shifts the formulas it moves (a sort,
	  Remove duplicates, an undo of either). Where they have nowhere to follow to, it is kept as typed, and its author
	  told; text typed into a row such a change emptied is put below its rows, told (`followed`, `#movedOff`). So in a
	  race too: on the loser's device, through the winner's changes (`#yieldRun`); on the winner's, the loser's change
	  done again goes through as first made, there (`#doAgain`) and here (`#follow`, `carriedAlong`). One judgement for
	  all of them (`throughChange`, `#neverThrough`, `#movedOff`).
	→ NOTE: a draft (a cell being typed in, not committed) still follows rule v5 (`line-shift.ts`) when a change
	  arrives, with or without these.
*/

import { formatCell, parseCell } from './address'
import { typedChanged } from './arrived-cells'
import { unwrapEmphasis } from './engine/input'
import { cellLine, cellRecordKey, lineKey, parseSheet, readSheetNote } from './format'
import { inverseOp, transformRuns } from './line-transform'
import type { CellData, Spreadsheet } from './model'
import { placeMoves, withoutOwnLines, type CellMove, type Undo } from './op-rebase'
import { followedCell, linesByRecord, movedAddress, movedCell, readsApart, replayOp, sameCell, sheetHash, type CellChange } from './op-replay'
import { isRaceAnswer, isSheetOp, lineOpBetween, type LineOp, type RaceAnswer, type SheetOp } from './sheet-ops'
import type { NoticeOptions } from './sheet-notice'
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
	/** The cell as it was made (null: cleared), and its line in the text (null: none), both as the text has them now. */
	value: CellData | null
	line: string | null
	/** The cell before: what someone who hadn't received this edit still has there. */
	original: CellData | null
	/** The send that carried it (`sent`), or null while not sent. */
	send: number | null
	/** For keeping the latest `maxEdits`. */
	order: number
	/**
	 * Its line as the text had it at this device's last write (`wrote`; unset: not written since it was made). It
	 * differs from `line` once an own structural change carried it since (`#carryOwn`).
	 */
	written?: string | null
	/** For an edit moved to where its record went (`place`): the line it left, see `Left`. */
	left?: Left
}

/**
 * The line an own edit left when it moved where its record went: where the text had it, as it was, and the send
 * that carried it. A device that had it but not the move, making a structural change, moved a copy of it with every
 * other line (`#follow` takes that copy out, `CellMove.copies`); without that, the value shows twice.
 */
interface Left {
	at: string
	line: string
	send: number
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
	/** The note's spreadsheet with this device's own lines taken out (and its own changes done again, when they lost a race). */
	theirs: Spreadsheet
	/** Own edits to put where their records went. */
	moves: OwnMove[]
	/** What to tell the person besides (a change undone, a sheet to check): none of it loses text. */
	notices: string[]
}

/**
 * Something to tell the person of their own edits (`OwnChanges.place`, `OwnChanges.lostOwn`), and, where it says text
 * they typed wasn't saved, that text apart (`copy`), whole and as typed, so the notice can offer it to copy
 * (`sheetNotice`). Formatting lost has no text, and a notice of an edit put elsewhere loses none: neither has it.
 */
export interface OwnNotice extends NoticeOptions {
	/** The sentence, without "Oxidian: ", which the notice adds. */
	message: string
}

/**
 * For own edits on rows an arriving change emptied (`OwnChanges.#movedOff`), through one batch of arrivals: where
 * this device showed things, and the rows below the change's rows taken by them.
 */
interface Emptied {
	/** What this device showed before the batch (null: not bound yet). */
	known: Spreadsheet | null
	/** The changes in the batch before this one, followed here: `known` is moved through them. */
	before: LineOp[]
	/**
	 * Whether no other change to this change's sheet is still to come in the batch: one is, and which row below is empty
	 * once it is done isn't known here. (One not followed here earlier in the batch, a race or a gap, leaves no own edit
	 * on the sheet to ask: see `OwnChanges.arrived`.)
	 */
	sure: boolean
	/** By `sheet!row` emptied: the row its edits were put in. */
	rows: Map<string, number>
	/** Rows taken by them, by `sheet!row`. */
	taken: Set<string>
}

/** An own edit's move, with what its author is told of it once placed (`OwnChanges.place`) besides any loss. */
interface OwnMove extends CellMove {
	/**
	 * Its formula, typed here and never through an arriving change, reads cells that change moved apart or took away
	 * (a range whose rows it scattered or reordered, a cell it deleted): kept as typed, read where it stands, said.
	 */
	apart?: true
	/**
	 * Where it was typed: a row an arriving change emptied and discarded (`rows`, -1), which held nothing at that
	 * change's author. It was put in the first empty row below the change's rows instead (`to`), said.
	 */
	movedOff?: string
	/**
	 * What was typed, where the edit was put below (`movedOff`) or couldn't be (`unplaced`): the notice quotes it, not
	 * `value`, which a change before this one in the batch, or this one, may have rewritten.
	 */
	typed?: string
	/**
	 * Ended on a row an arriving change to the rows discarded, without being put below: a change in the same batch on
	 * the sheet wasn't followed here (a race, a gap), or another is still to come, so what the row held at that change's
	 * author, or which row below is empty, isn't known here (`#movedOff`). Never said "deleted": the row is still there.
	 */
	unplaced?: true
}

/**
 * One of the texts typed here lately (`OwnChanges.#typed`): what `lostOwn` looks for when another device passes over
 * one of this device's lines. It holds, and nothing is said, where its cell still has it, or has what it changed.
 */
interface TypedHere {
	sheet: string
	/** The cell it is in now. */
	at: string
	/** The cell as the edit left it: what its line, passed over, says (`lostOwn` finds it by this). */
	value: CellData
	/**
	 * What the edit replaced (null: an empty cell): what it changed is what `missingOf` looks for, so a restyle holds
	 * wherever its cell has that look, whatever text another change wrote inside it, and a retyping wherever its text
	 * is, in whatever look.
	 */
	before: CellData | null
}

/** Own changes that lost a race, worked out (`#yieldRun`): what to take out and put back, and what to do again. */
interface Yielded {
	/** The sheets the race's changes were on. */
	sheets: Set<string>
	/** The winner's change given way to: what the answer names (`RaceAnswer`). */
	to: string
	undo: Undo
	/** Ours, done after the winner's (null: there is no exact way, and ours stay undone). */
	again: LineOp[] | null
	/** What ours made beyond what their ops say, to be written again once they are done again (`#doAgain`). */
	restored: Restored[]
	/**
	 * What the first of ours was made from, the winner's changes done on it: a cell the text holds otherwise was received
	 * after ours was first made, and never went through it (`#doAgain`).
	 */
	madeFrom: Spreadsheet
}

/**
 * One cell an own change made that its op alone doesn't make: an undo brings back what its step had, from history,
 * never from its op (the row or column a delete took, the duplicate Remove duplicates took, a formula the delete
 * left reading `#REF!`). Done again after a race it lost (`#doAgain`), replaying the op alone lost it, on every
 * device and without a word (`beyondOps`).
 */
interface Restored {
	/** The sheet it is on. */
	sheet: string
	/** Where it lands once the winner's changes and ours are done again. */
	at: string
	/** What the change made there (null: it left nothing there). */
	cell: CellData | null
	/**
	 * What the op alone makes there, moved as the place moved: what is there then unless someone changed it since, in
	 * which case theirs stays, as a cell changed elsewhere since stays through an undo agreed first (`SheetSession.#travel`).
	 */
	plain: CellData | null
}

/** A new random id. */
const newId = () => Math.random().toString(36).slice(2, 12)

/** The key of a cell's own edits. */
const cellKeyOf = (sheet: string, at: string) => `${sheet}!${at}`

/** A race, as `OwnChanges.#races` remembers it: the first own change raced, and the other change's author. */
const raceKey = (run: readonly { op: SheetOp }[], author: string) => `${run[0].op.id}|${author}`

/** "rows" or "columns": what a change moved. */
const linesOf = (op: LineOp) => (op.kind === 'rows' || op.axis === 'row' ? 'rows' : 'columns')

/** This device's recent changes to one live spreadsheet, and what another device's structural change does to them. */
export class OwnChanges {
	/** What the next change is made from: the spreadsheet as the view last had it. */
	#known: Spreadsheet | null = null
	/** Own cell edits, by `cellKeyOf`. */
	#cells = new Map<string, OwnCell>()
	/**
	 * Text typed here lately, the newest last (`maxEdits` kept), each in the cell it is in now (followed through every
	 * structural change, own or arriving): what `lostOwn` knows for this device's own. Apart from `#cells`, which
	 * forgets an edit another device's structural change moved.
	 */
	#typed: TypedHere[] = []
	#order = 0
	#ops: OwnOp[] = []
	/** Structural changes made here, and answers to races lost, waiting to go out (`take`). */
	#outbox: (SheetOp | RaceAnswer)[] = []
	/** Sends so far (`sent`). */
	#sends = 0
	/**
	 * Races decided, by the first own change raced and the other author: whether ours won. Decided by the first
	 * change of that author to arrive, compared with that first own one; both devices compare the same two.
	 */
	#races = new Map<string, boolean>()
	/** The authors of changes that lost a race to ours, whose answer is awaited (`wins`). */
	#waiting = new Set<string>()
	/**
	 * By the author of a change that lost a race to ours, until its answer: how many of our sends it hadn't received.
	 * Its changes done again (`SheetOp.redo`) were done on what it had by then, own edits it hadn't had at first included.
	 */
	#won = new Map<string, number>()

	/** Bound live (or let go): nothing from before is kept, and the next change is made from `spreadsheet`. */
	reset(spreadsheet: Spreadsheet | null): void {
		this.#known = spreadsheet
		this.#cells.clear()
		this.#typed = []
		this.#ops = []
		this.#outbox = []
		this.#sends = 0
		this.#races.clear()
		this.#waiting.clear()
		this.#won.clear()
	}

	/** The view shows `spreadsheet`, read or merged in from elsewhere: the next change is made from it. */
	seen(spreadsheet: Spreadsheet): void {
		this.#known = spreadsheet
	}

	/**
	 * A change made here, from what the view last had to `next`: a structural change goes out beside the text,
	 * and the cells any other change edited are kept.
	 * @returns the structural change it was, if one
	 */
	changed(next: Spreadsheet): LineOp | null {
		const previous = this.#known
		this.#known = next
		if (!previous || previous === next) return null
		const op = lineOpBetween(previous, next)
		if (op) this.#madeOp(previous, next, op)
		else this.#madeEdits(previous, next)
		return op
	}

	/** The structural changes made since last asked, and answers to races lost, to go out beside the text (`LiveTextView.ops`). */
	take(): (SheetOp | RaceAnswer)[] {
		return this.#outbox.splice(0)
	}

	/**
	 * Decides the races other devices' changes in `arrivals` start with own ones (each once: `arrived` goes by the
	 * same decision), before anything that arrived is shown.
	 * @returns whether ours won one: its loser does its own again after ours and answers, and until the answer comes
	 *   (`answered`) what arrived is held, not shown (see the section note)
	 */
	wins(arrivals: readonly LiveArrival[], text: string): boolean {
		const sheets = new Set(readSheetNote(text).spreadsheet.sheets.map((s) => s.sheet))
		let won = false
		for (const { op, unseen, author } of arrivals) {
			if (!isSheetOp(op) || !sheets.has(op.sheet)) continue
			const run = this.#run(op, unseen)
			if (!run.length || this.#races.has(raceKey(run, author)) || !this.#ownWins(run, op, author)) continue
			won = true
			this.#waiting.add(author)
		}
		return won
	}

	/** Whether every race ours won (`wins`) has been answered, `arrivals` included. */
	answered(arrivals: readonly LiveArrival[]): boolean {
		for (const { op, author } of arrivals) if (isRaceAnswer(op)) this.#waiting.delete(author)
		return !this.#waiting.size
	}

	/**
	 * Where this device's latest edit of a cell whose line the text had as `line` at the last write (`wrote`) is now:
	 * its line, carried by any own structural change since, or null when `line` is no such edit's (someone else's, an
	 * older edit of ours, or one too old to be kept).
	 */
	ownLineNow(line: string): string | null {
		for (const cell of this.#cells.values()) {
			const latest = cell.edits.at(-1)
			if (latest?.written === line) return latest.line
		}
		return null
	}

	/**
	 * Other devices took `lines` out, or wrote over them, as values that lost to ones written at the same moment
	 * (`LostLine`): for each this device made lately on that sheet (`#typed`) whose cell (followed to where it is now)
	 * is missing something of it in `text` (what this device has, what came with it taken in, `missingOf`), what to
	 * tell the person, once each: lost text with it to copy, one notice each; looks lost alone, one notice for all.
	 * → KEY: the coordinator's two-lines sentences, Calls 1 and 2 (a): "also changed elsewhere", never "at the same
	 *   moment" (this device can't know when the other was made: one made offline arrives hours apart), the cell named
	 *   with its sheet's name, and a look lost alone said as formatting (approved L1-L3), never "your text".
	 * → GOTCHA: a line names the cell as the other device had it, which a structural change between the two may move
	 *   (one that reached one of them and not yet the other): so the text decides, and the cell only between several.
	 *   The same text typed lately in two cells, both since taken out, may name the wrong one of them.
	 * @returns the notices, in the order the lines name them
	 */
	lostOwn(lines: readonly string[], text: string): OwnNotice[] {
		const read = readSheetNote(text).spreadsheet
		// (Where the race machinery still keeps the edit, its line is the surer place: `#typed` follows the changes as
		// they arrive, which a race done again reorders.)
		const kept = [...this.#cells.values()].map((cell) => cell.edits.at(-1)?.value).filter((value): value is CellData => !!value && text.includes(cellLine(value) ?? '\0'))
		// (Missing nothing: a restyle whose look is on the cell around another's text, a retyping whose text is there in
		// another's look. An undo done again after losing a race writes back what it brought back in her look
		// (`withRestored`), and a look and a text made at the same moment are written together (`lookAndTextMerged`):
		// Basia's bold of D1 reading #REF!, his undo of the delete done again, D1 **=B3*2**, her `**=#REF!*2**` passed over.)
		const missing = (typed: TypedHere) => missingOf(this.#chainedBefore(typed), typed.value, read.cells.find((cell) => cell.sheet === typed.sheet && cell.cell === typed.at))
		const holds = (typed: TypedHere) => {
			const now = missing(typed)
			return (!now.text && !now.emphasis && !now.styling) || kept.some((value) => value.sheet === typed.sheet && sameContent(value, typed.value))
		}
		const at = (typed: TypedHere) => `${read.sheets.find((sheet) => sheet.sheet === typed.sheet)?.name ?? typed.sheet}!${typed.at}`
		const notices: OwnNotice[] = []
		const looks: string[] = []
		for (const line of lines) {
			const lost = parseSheet(line).cells[0]
			if (!lost) continue
			const gone = this.#typed.filter((typed) => typed.sheet === lost.sheet && sameContent(typed.value, lost) && !holds(typed))
			const which = gone.find((typed) => typed.at === lost.cell) ?? gone[0]
			if (!which) continue
			// (Before it goes: what it replaced is read back along the edits before it, `#chainedBefore`.)
			const now = missing(which)
			this.#typed.splice(this.#typed.indexOf(which), 1)
			if (!now.text || !lost.input) {
				looks.push(at(which))
				continue
			}
			const message = now.styling ? lostTextAndLookNotice(at(which), lost.input) : `${at(which)} was also changed elsewhere, so your text wasn't saved: ${lost.input}`
			notices.push({ message, copy: lost.input })
		}
		if (looks.length) notices.push({ message: lostLookNotice(looks) })
		return notices
	}

	/**
	 * @description What this device's edits of `typed`'s cell replaced, from the first of them `#typed` still has that
	 * the next one was made over: typed text and then made bold, the text is this device's too.
	 * → GOTCHA: this device can't know which of its edits the other device had. Counted from the first, a look made over
	 *   text the other device had and replaced may be said lost with that text; counted from the last, text it never had
	 *   would be lost unsaid. The first errs toward telling.
	 * @param typed - one of `#typed`
	 * @returns what the first of the run replaced (null: an empty cell)
	 */
	#chainedBefore(typed: TypedHere): CellData | null {
		let first = typed
		for (let index = this.#typed.indexOf(typed) - 1; index >= 0; index--) {
			const earlier = this.#typed[index]
			if (earlier.sheet !== first.sheet || earlier.at !== first.at) continue
			if (!first.before || !sameContent(earlier.value, first.before)) break
			first = earlier
		}
		return first.before
	}

	/** Text typed here lately, each where `op` (done on `sheets`) takes its cell: one it deletes is forgotten. */
	#typedThrough(op: LineOp, sheets: Spreadsheet): void {
		this.#typed = this.#typed.flatMap((typed) => {
			if (typed.sheet !== op.sheet) return [typed]
			const at = movedAddress(sheets, typed.sheet, typed.at, op)
			return at ? [{ ...typed, at }] : []
		})
	}

	/** The view wrote its text: every own edit's line is the text's now (see `ownLineNow`). */
	wrote(): void {
		for (const cell of this.#cells.values()) for (const edit of cell.edits) edit.written = edit.line
	}

	/** No answer came in time (a loser that went away): what arrived is shown as it is, and none is awaited. */
	stopWaiting(): void {
		this.#waiting.clear()
	}

	/**
	 * A send went out (one the binding counts): every change made since went with it, unless `carried` is false (only
	 * entries went, the view holding its text back: `barrier.ts`), and they are still to be sent.
	 */
	sent(carried = true): void {
		this.#sends++
		if (carried) for (const cell of this.#cells.values()) for (const edit of cell.edits) edit.send ??= this.#sends
		if (carried) for (const own of this.#ops) own.send ??= this.#sends
		// (Sent long enough ago, no change can still race them: `keptSends`.)
		const stale = this.#sends - keptSends
		for (const [key, cell] of this.#cells) if (cell.edits.every((edit) => edit.send !== null && edit.send <= stale)) this.#cells.delete(key)
		this.#ops = this.#ops.filter((own) => own.send === null || own.send > stale)
		const ids = new Set(this.#ops.map((own) => own.op.id))
		for (const key of this.#races.keys()) if (!ids.has(key.slice(0, key.indexOf('|')))) this.#races.delete(key)
	}

	/**
	 * Other devices' structural changes arrived with `text` (oldest first): which own edits follow their records,
	 * and, where an own change raced one, whether ours is done again after theirs (see the section note).
	 * @returns what to do, or null when none of it touches anything of this device's
	 * @sideeffect forgets own edits that can no longer be told apart; replaces own changes done again with new ones
	 *   (they go out at the next send)
	 */
	arrived(arrivals: readonly LiveArrival[], text: string): Fix | null {
		const read = readSheetNote(text).spreadsheet
		const moves = new Map<string, OwnMove>()
		const notices: string[] = []
		let yielded: Yielded | null = null
		// (Own edits moved off rows an arriving change emptied go below its rows, those of one row together: `#movedOff`.)
		const emptied = { rows: new Map<string, number>(), taken: new Set<string>() }
		// (The changes followed so far in this batch: `#movedOff` reads through them what this device showed, and what each
		// change's author had, by the time of each.)
		// → NOTE: no record is kept of the sheets a change wasn't followed on (a race, a gap): none is followed again in the
		//   batch. A further change on the sheet of a race settled in it is only told of, and a gap forgets the sheet's own
		//   edits; so `#movedOff` only asks whether another change to the sheet is still to come (`Emptied.sure`). Such a
		//   record was kept, and read twice, and nothing could tell it was: every mutant of it lived (review 2). Two races
		//   lost in one batch, which only a third device brings, aren't worked out (the section's GOTCHA).
		const followedSoFar: LineOp[] = []
		for (let i = 0; i < arrivals.length; i++) {
			const { op, unseen, gap, author } = arrivals[i]
			if (isRaceAnswer(op)) {
				// (For what our change raced in the first place: the loser's undo put back what it had when it made its own.)
				this.#reassert(Math.max(unseen, this.#won.get(author) ?? 0), read, moves)
				this.#won.delete(author)
				continue
			}
			if (!isSheetOp(op) || !read.sheets.some((s) => s.sheet === op.sheet)) continue
			this.#typedThrough(op, read)
			const name = read.sheets.find((s) => s.sheet === op.sheet)!.name
			// (On top of a race settled in this same batch, what a further change does can't be worked out here.)
			if (yielded?.sheets.has(op.sheet)) {
				notices.push(`Someone changed the ${linesOf(op)} of ${name} at the same moment as you: check that its cells are where they should be.`)
				continue
			}
			const run = this.#run(op, unseen)
			if (run.length) {
				// Ours won: its author does theirs again after ours (`redo`), and own edits follow that instead.
				// (Not followed, and nothing lost by it: its author takes it out of the text before doing it again, so it moves
				// nothing here.)
				if (this.#ownWins(run, op, author)) {
					this.#won.set(author, Math.max(this.#won.get(author) ?? 0, unseen))
					continue
				}
				// The winner's changes that came with it, racing the same own ones: done together.
				const winners = [op]
				for (let next = arrivals[i + 1]; next && next.author === author && isSheetOp(next.op) && this.#run(next.op, next.unseen)[0] === run[0]; next = arrivals[i + 1]) {
					winners.push(next.op as SheetOp)
					i++
				}
				const afterWinners = arrivals.slice(i + 1).some((next) => isSheetOp(next.op) && next.op.sheet === op.sheet)
				yielded = this.#yieldRun(run, winners, unseen, read, text, moves, notices, { ...emptied, known: this.#known, before: [...followedSoFar], sure: !afterWinners })
				continue
			}
			// What its author's missing changes did is unknown: own edits on the sheet are left as merged.
			if (gap) {
				this.#forgetSheet(op.sheet, moves)
				continue
			}
			// Done again after ours by the loser of a race ours won: on what it had then, so own edits it hadn't had when
			// it first made it went too, moved with the rest of the sheet, or deleted (and their author is told).
			const lost = op.redo ? this.#won.get(author) : undefined
			const raced = Math.max(unseen, lost ?? 0)
			// (Every sheet's: one change also rewrites the formulas on other sheets that read the lines it moved.)
			// (Another change to the sheet still to come in this batch moves its rows again: which row below is empty then
			// isn't known yet.)
			const later = arrivals.slice(i + 1).some((next) => isSheetOp(next.op) && next.op.sheet === op.sheet)
			const context = { ...emptied, known: this.#known, before: [...followedSoFar], sure: !later }
			const lines = this.#authorsLines(text, unseen, read)
			for (const [key, cell] of this.#cells) this.#follow(key, cell, op, raced, unseen, read, moves, context, lines)
			followedSoFar.push(op)
		}
		const last = (move: OwnMove) => this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits.at(-1)?.value
		// (One kept as typed where it was is placed too: its author is told, `place`. So is one left where it was, as it was,
		// beside another line for its cell: its author's, rewritten in place by their change, both in the text and the first
		// shown. Dropped, the two stayed: Basia's bold `=B3*10` in E2, which Arthur's undo had rewritten to `=B4*10`, showed
		// 70 on both devices, reading the duplicate, unsaid.)
		const changed = (move: OwnMove) => move.again || move.apart || move.to !== move.from || !sameCell(move.value, last(move))
		const keyOf = (move: OwnMove) => cellRecordKey(move.sheet, move.lineAt ?? move.from)
		const idle = [...moves.values()].filter((move) => !changed(move) && move.line)
		const keyed = idle.length ? blockLinesAt(text, new Set(idle.map(keyOf))) : new Map<string, string[]>()
		const beside = (move: OwnMove) => {
			const there = keyed.get(keyOf(move)) ?? []
			return there.includes(move.line!) && there.some((line) => line !== move.line)
		}
		const wanted = [...moves.values()].filter((move) => changed(move) || (!!move.line && beside(move)))
		if (!wanted.length && !yielded && !notices.length) return null
		// (Each moves, its line found or written over; one whose line someone cleared ends, told of: `withoutOwnLines`.)
		const { spreadsheet, cleared } = withoutOwnLines(text, wanted, yielded?.undo ?? null)
		const theirs = yielded?.again ? this.#doAgain(yielded.again, spreadsheet, yielded.restored, yielded.madeFrom) : spreadsheet
		// (After own changes done again: the winner, holding what arrived until now, then takes all of it in at once.)
		if (yielded) this.#outbox.push({ kind: 'answer', id: newId(), to: yielded.to })
		// (Not one written again (`again`): after a race whose later changes weren't followed, its line may be anywhere.)
		const ended = (move: OwnMove) => cleared.includes(move) && !move.again
		return { theirs, moves: wanted.map((move) => (ended(move) ? { ...move, to: null, cleared: true } : move)), notices }
	}

	/**
	 * Writes a fix's moves into what the view is about to show (`placeMoves`), and keeps the moved edits as own edits
	 * at their new places, to go out with the next send. An own edit of a cell's look alone, or of its text alone, that
	 * another change made at the same moment the other way is written with it (`lookAndTextMerged`).
	 * @param next - what the view would show: `fix.theirs`, with its unsent changes merged in
	 * @returns what to show, and what to tell the person: with the text each edit that ended had typed, to copy
	 */
	place(fix: Fix, next: Spreadsheet): { spreadsheet: Spreadsheet; notices: OwnNotice[] } {
		// (What the view showed before this batch: `seen` takes what it shows next only once this returns.)
		const shown = shownBefore(this.#known, fix.theirs)
		const moves = fix.moves.map((move) => lookAndTextMerged(move, fix.theirs, shown))
		const done = placeMoves(next, fix.theirs, moves)
		const left = new Map(done.moved.map((move) => [move, this.#leftBy(move)]))
		for (const move of [...done.moved, ...done.lost]) this.#cells.delete(cellKeyOf(move.sheet, move.from))
		for (const move of done.moved) this.#record(move.sheet, move.to!, move.expected, move.value, left.get(move))
		const notices: OwnNotice[] = fix.notices.map((message) => ({ message }))
		const sheetName = (sheet: string) => next.sheets.find((s) => s.sheet === sheet)?.name ?? sheet
		// (The moves themselves, in their order: `placeMoves` hands back the very ones it was given.)
		const lost = new Set<CellMove>(done.lost)
		notices.push(...endedNotices(moves.filter((one) => lost.has(one)), done.spreadsheet, sheetName, shown))
		const placed = new Set<CellMove>(done.moved)
		for (const move of moves) {
			if (!move.movedOff || !placed.has(move)) continue
			const typed = move.value?.input
			// (Nothing to copy: it was put below, not lost. One kept as typed says so in the same notice, not a second.)
			notices.push({ message: movedOffNotice(move.movedOff, move.to!, typed, !!move.apart, move.typed) })
			// (Made here, in the cell it is in now, an empty row's: `lostOwn` knows it there.)
			if (move.value && cellLine(move.value)) this.#typed.push({ sheet: move.sheet, at: move.to!, value: move.value, before: null })
		}
		this.#typed.splice(0, this.#typed.length - maxEdits)
		const apart = moves.filter((move) => placed.has(move) && move.apart && !move.movedOff && move.value?.input).map((move) => ({ input: move.value!.input!, at: `${sheetName(move.sheet)}!${move.to}` }))
		// (Nothing to copy: each formula is kept, as typed, in its cell.)
		if (apart.length) notices.push({ message: apartNotice(apart) })
		return { spreadsheet: done.spreadsheet, notices }
	}

	/**
	 * Own changes whose send `op`'s author hadn't received: those it raced, oldest first. On any sheet: one on
	 * another still rewrites formulas there that read its lines, and the two compose exactly (`transformPair`).
	 */
	#run(op: SheetOp, unseen: number): OwnOp[] {
		return this.#ops.filter((own) => this.#raced(own.send, unseen))
	}

	/**
	 * Whether ours wins the race `op` starts with own changes `run` (decided once per race, the same way on both
	 * devices: the lower id of the first change on each side wins).
	 * @sideeffect remembers the decision
	 */
	#ownWins(run: OwnOp[], op: SheetOp, author: string): boolean {
		const race = raceKey(run, author)
		const ownWins = this.#races.get(race) ?? run[0].op.id < op.id
		this.#races.set(race, ownWins)
		return ownWins
	}

	/** Whether a send (null: not sent yet) is among the latest `unseen` the arriving change's author hadn't received. */
	#raced(send: number | null, unseen: number): boolean {
		return send === null || send > this.#sends - unseen
	}

	/**
	 * @description The author's lines, for an arriving change followed here (`authorsLine`): the text with this device's
	 * own lines its author hadn't received taken out. Left in, one at the address of the author's line for its cell,
	 * which their change rewrote in place, shadowed it: parsing keeps a record's first line. (As `#yieldRun`'s `landing`
	 * does in a race.)
	 * @param unseen - the sends of ours the change's author hadn't received
	 * @param read - the text's spreadsheet, given back when there are none to take out
	 */
	#authorsLines(text: string, unseen: number, read: Spreadsheet): Spreadsheet {
		const ours = [...this.#cells.values()].flatMap((cell) => {
			const first = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
			return first === -1 ? [] : [this.#moveOf(cell, first)]
		})
		return ours.some((move) => move.line) ? withoutOwnLines(text, ours, null).spreadsheet : read
	}

	/**
	 * One cell's own edits, through one arriving change: followed to where it took their record when its author
	 * hadn't received them, else (moved along with everything else) forgotten if it moved them.
	 * @param raced - the sends of ours to follow it with: those its author hadn't received, or more (`#won`)
	 * @param unseen - the sends of ours its author hadn't received: one it had, it moved with every other line
	 *   (`carriedAlong`), whether or not the edit follows it
	 * @param emptied - for an edit on a row the change emptied (`#movedOff`)
	 * @param lines - the author's lines, where an edit's author's line is looked for (`#authorsLines`)
	 */
	#follow(key: string, cell: OwnCell, op: LineOp, raced: number, unseen: number, read: Spreadsheet, moves: Map<string, OwnMove>, emptied: Emptied, lines: Spreadsheet): void {
		const first = cell.edits.findIndex((edit) => this.#raced(edit.send, raced))
		const started = moves.get(key)
		if (first === -1) {
			// Its author had them, and moved their line with every other. After an earlier change in this batch that
			// hadn't (a move begun), the move goes on from where that put the line, as well as to where its record went.
			if (started) {
				moves.set(key, carriedAlong(started, op, read, false, lines))
				return
			}
			const last = cell.edits.at(-1)!.value
			const moved = movedCell(read, last ?? { sheet: cell.sheet, cell: cell.at }, op)
			if (moved?.cell !== cell.at || (last && !sameCell(moved, last))) {
				this.#cells.delete(key)
				moves.delete(key)
			}
			return
		}
		// (Done again on what its author had by then: the edit's line went with every other.)
		const sent = lastSent(cell.edits)
		const had = !!sent && !this.#raced(sent.send, unseen)
		// (Edited again since, not sent yet: the line in the text is still the one its author had, moved with every other.
		// Looked for as none, it was never taken out, and the edit ended as "changed elsewhere": 0.6.0 to 0.6.1.)
		const from = started ?? (had ? { ...this.#moveOf(cell, first), line: sent.line } : this.#moveOf(cell, first))
		// (Judged against the change as its command was first made: a change done again after ours, on what its author had
		// by then, was first made without the edits it raced (`raced`), which never went through that command.)
		const through = (had ? carriedAlong : followed)(from, op, read, this.#neverThrough(cell, raced), lines)
		const move = through.to === null && from.to !== null ? this.#movedOff(from.to, through, op, raced, read, emptied) : through
		moves.set(key, { ...move, ...this.#copyOf(cell, op, unseen, read, move) })
	}

	/**
	 * @description Whether the value an own cell's edits leave holds what an arriving change's author never had: its
	 * latest edit not received by them, typed otherwise than what they had there (`typedChanged`: inside any emphasis).
	 * That value never went through their change, and its formula follows the cells it reads (`followed`). One that only
	 * made a formula of theirs bold or italic (Markdown round the input: `emphasis.ts`), or gave it a style or number
	 * format, says what went through the change, and moves as its line moved.
	 * @param unseen - the sends of ours the change's command was first made without: those its author hadn't received,
	 *   or, for a change done again by the loser of a race ours won, those it hadn't when it first made it (`#follow`)
	 */
	#neverThrough(cell: OwnCell, unseen: number): boolean {
		const firstUnseen = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
		return firstUnseen !== -1 && typedChanged(cell.edits[firstUnseen].original?.input, cell.edits.at(-1)!.value?.input)
	}

	/**
	 * @description An own edit in a row an arriving change emptied and discarded (`rows`, -1: the row an undo of Remove
	 * duplicates leaves for the duplicate it brings back, or a blank duplicate it removes), which held nothing at the
	 * change's author but this device's edits they hadn't received: put in the first row below the change's rows that
	 * holds nothing, here or in the text, those of one row together, and said (`OwnMove.movedOff`).
	 * → KEY: a formula put below never went through the change (nothing of its row was the author's), so its
	 *   references follow the cells they read as on the agreed path (`throughChange`), those to its own row to where
	 *   that row's edits go; where one has nowhere to follow to, it is kept as typed, and both are said in one notice
	 *   (`OwnMove.apart`). Put below as typed, Basia's `=B3*2` in the row Arthur's undo of Remove duplicates filled,
	 *   meaning c's qty, read the duplicate a it brought back, on every device, said only to have been put below.
	 * → GOTCHA: a row that held a record of theirs (a duplicate Remove duplicates deletes) went with that record, and
	 *   the edit ends with it, said, as before.
	 * → GOTCHA: what the row held, and which row below is empty, are read from what this device showed before the batch,
	 *   moved through the batch's earlier changes (`Emptied.before`). With another change to the sheet still to come in the
	 *   batch, which row below is empty isn't known: the edit ends, said truly (`OwnMove.unplaced`), never "deleted". (After
	 *   one this device didn't follow, a race or a gap, no own edit on the sheet is followed again in the batch.)
	 * @param at - where the edit was before the change
	 * @param move - the move through the change, which ended it (`to` null)
	 * @param unseen - the sends of ours the change's command was first made without (`#neverThrough`)
	 * @param read - what the text holds in the rows the change leaves, where the row below is counted: the text on the
	 *   agreed path; in a race this device lost, the text with ours done again after theirs (`#yieldRun`'s `landing`)
	 * @returns the move below, or `move` as it is when the edit isn't one of these
	 * @sideeffect takes the row it puts the edits in (`Emptied.taken`)
	 */
	#movedOff(at: string, move: OwnMove, op: LineOp, unseen: number, read: Spreadsheet, emptied: Emptied): OwnMove {
		// (Ended by a `rows` change, it was on one of the rows it discards, within its columns: nothing else ends there.)
		if (op.kind !== 'rows') return move
		// (As she typed it, for the notice: the value may be it rewritten, by this change or one before it in the batch.)
		const typed = this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits.at(-1)?.value?.input
		const asTyped = typed === undefined ? {} : { typed }
		const known = emptied.known
		if (!known || !emptied.sure) return { ...move, ...asTyped, unplaced: true }
		const place = parseCell(at)!
		const last = op.first + op.order.length
		const inCols = (col: number) => col >= op.cols[0] && col <= op.cols[1]
		const rowOf = (cell: CellData) => (cell.sheet === op.sheet ? parseCell(cell.cell) : null)
		// (What this device showed, and what the change's author had, by the time of the change.)
		const through = (start: Spreadsheet) => emptied.before.reduce((state, earlier) => replayOp(state, earlier), start)
		const shown = through(known)
		const held = through(this.#theirsIn(known, unseen)).cells.some((cell) => rowOf(cell)?.row === place.row && inCols(rowOf(cell)!.col))
		if (held) return move
		const key = `${op.sheet}!${place.row}`
		let row = emptied.rows.get(key)
		if (row === undefined) {
			// (The rows that hold anything, gathered once: asked of every cell for every row, the search was quadratic, and
			// it runs as what arrived is taken in: 6.7 s with 5,000 rows below the change's.)
			const holding = new Set<number>()
			for (const state of [read, shown]) for (const cell of state.cells) holding.add(rowOf(cell)?.row ?? -1)
			const filled = (r: number) => emptied.taken.has(`${op.sheet}!${r}`) || holding.has(r)
			row = last
			while (filled(row)) row++
			emptied.rows.set(key, row)
			emptied.taken.add(`${op.sheet}!${row}`)
		}
		// (The change as it takes the row's edits: below its rows instead of discarding them, the rest as it is.)
		const below: LineOp = { ...op, order: op.order.map((to, index) => (op.first + index === place.row ? row : to)) }
		const taken = move.value ? throughChange(read, { ...move.value, sheet: op.sheet, cell: at }, below, true) : null
		const value = taken ? { value: taken.cell, ...(taken.apart ? { apart: true as const } : {}) } : {}
		return { ...move, ...value, ...asTyped, to: formatCell({ row, col: place.col }), expected: null, movedOff: move.from }
	}

	/**
	 * @description What an arriving change's author had of what this device shows: each own edit they hadn't received
	 * replaced by what it replaced (`OwnEdit.original`), and gone where that was nothing.
	 * @param shown - what this device shows
	 * @param unseen - the sends of ours the change's command was first made without (`#neverThrough`)
	 */
	#theirsIn(shown: Spreadsheet, unseen: number): Spreadsheet {
		const replaced = new Map<string, CellData | null>()
		for (const [key, cell] of this.#cells) {
			const firstUnseen = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
			const original = firstUnseen === -1 ? undefined : cell.edits[firstUnseen].original
			if (original !== undefined) replaced.set(key, original && { ...original, sheet: cell.sheet, cell: cell.at })
		}
		const kept = shown.cells.filter((cell) => !replaced.has(cellKeyOf(cell.sheet, cell.cell)))
		const had = [...replaced.values()].filter((cell): cell is CellData => cell !== null)
		return { ...shown, cells: [...kept, ...had] }
	}

	/**
	 * Where `op`'s author, who had the line an own edit left when it moved (`Left`) but not the move, put a copy of
	 * it: to be taken out with the edit's own line.
	 */
	#copyOf(cell: OwnCell, op: LineOp, unseen: number, read: Spreadsheet, move: CellMove): Pick<CellMove, 'copies'> {
		const left = cell.edits.at(-1)?.left
		if (!left || this.#raced(left.send, unseen)) return {}
		const at = movedAddress(read, cell.sheet, left.at, op)
		const copied = at ? movedCell(read, { ...(JSON.parse(left.line) as CellData), sheet: cell.sheet, cell: left.at }, op) : null
		const line = copied ? cellLine(copied) : null
		return at && line ? { copies: [...(move.copies ?? []), { at, line }] } : {}
	}

	/** A cell's own edits from the `first` an arriving change raced, as a move starting where they are. */
	#moveOf(cell: OwnCell, first: number): CellMove {
		// The line in the text is the last raced edit sent (an earlier one's the author had moved with the rest).
		const sent = lastSent(cell.edits.slice(first))
		const raced = cell.edits.slice(first, -1).map((edit) => edit.value)
		return { sheet: cell.sheet, from: cell.at, line: sent?.line ?? null, to: cell.at, value: cell.edits.at(-1)!.value, expected: cell.edits[first].original, ...(raced.length ? { mine: raced } : {}) }
	}

	/**
	 * The answer to a race (`RaceAnswer`) arrived: own edits its author hadn't received that the text no longer shows
	 * are written again where they are. The loser's undo put back what it had: beside an own line (and the first line
	 * of a cell is the one read), or where an own edit had cleared the cell. That was what they replaced
	 * (`CellMove.expected`), so they win over it; anything else there was written by someone else, and they end, told
	 * of (`place`), as any own edit would. One not sent yet is no exception: kept as merged in, it would be written
	 * over the loser's own edit of the cell without a word to anyone.
	 */
	#reassert(unseen: number, read: Spreadsheet, moves: Map<string, OwnMove>): void {
		for (const [key, cell] of this.#cells) {
			const first = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
			if (first === -1 || moves.has(key)) continue
			const shown = read.cells.find((c) => c.sheet === cell.sheet && c.cell === cell.at)
			if (!sameCell(shown, cell.edits.at(-1)!.value)) moves.set(key, { ...this.#moveOf(cell, first), again: true })
		}
	}

	/**
	 * Own changes that lost a race to `winners` (see the section note): what to take out of the text and put back,
	 * ours again after theirs where there is an exact way, and own edits the winner hadn't received moved there.
	 */
	#yieldRun(run: OwnOp[], winners: SheetOp[], unseen: number, read: Spreadsheet, text: string, moves: Map<string, OwnMove>, notices: string[], emptied: Emptied): Yielded {
		const ours = run.map((own) => own.op)
		const both = transformRuns(ours, winners, false)
		// Every record ours changed, at our latest line there.
		const mine = new Map<string, string | null>()
		for (const own of run) {
			const before = linesByRecord(own.before)
			const after = linesByRecord(own.after)
			for (const key of new Set([...before.keys(), ...after.keys()])) if (before.get(key) !== after.get(key)) mine.set(key, after.get(key) ?? null)
		}
		// Own edits the winner hadn't received go through the winner's changes done after ours, or (no exact way) back
		// through ours (ending in a line ours added) and on through the winner's. Those it had are in what both started from.
		const back = both ? [] : [...ours].reverse().map(inverseOp)
		const on = both ? both[1] : winners
		const racing = new Map<string, number>()
		for (const [key, cell] of this.#cells) {
			const first = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
			if (first === -1) {
				this.#cells.delete(key)
				moves.delete(key)
				continue
			}
			racing.set(key, first)
			// (Its line is taken out as a move; where nothing is left, the winner's goes back.)
			mine.set(cellRecordKey(cell.sheet, cell.at), null)
		}
		const undo = { mine, restore: restoredLines(run[0].before, winners, mine) }
		// (What the text will hold, ours taken out and done again after theirs (`#doAgain`): the rows the own edits end in
		// are counted there, as the agreed path counts them in the text. The text as merged holds the winner's lines where
		// the winner put them, without ours done again: text the winner typed below its rows was looked for a row too high,
		// and an emptied row's edits were put beside it.)
		const ownLines = [...racing].map(([key, first]) => this.#moveOf(this.#cells.get(key)!, first))
		const landing = (both ? both[0] : []).reduce((state, op) => replayOp(state, op), withoutOwnLines(text, ownLines, undo).spreadsheet)
		// (`landing` is where all of the winner's changes leave things; each of them, with the winner's later ones taken back
		// off it, is where that one leaves them: where the winner's lines are looked for, and an emptied row's edits
		// counted. The later ones then take the edit on from there.)
		const heres = on.map((_, index) => on.slice(index + 1).reverse().map(inverseOp).reduce((state, later) => replayOp(state, later), landing))
		for (const [key, first] of racing) {
			const cell = this.#cells.get(key)!
			// (Back through ours as ours moved them, as copied; on through the winner's as on the agreed path: a formula the
			// winner never had follows what it reads, or is kept as typed and said, and what it typed into a row the winner's
			// change empties goes below, said: `followed`, `#movedOff`, read through what is done before each. What an edit
			// replaced, the winner had, and moved its way: `authorsLine`, in `heres`. Back through ours, nothing holds our
			// lines as ours moved them (the text holds the winner's), so ours move it as their command moves lines: null.)
			const returned = back.reduce<OwnMove>((move, op) => followed(move, op, read, false, null), { ...this.#moveOf(cell, first), again: true })
			const follows = this.#neverThrough(cell, unseen)
			const onward = (move: OwnMove, op: LineOp, index: number): OwnMove => {
				const through = followed(move, op, read, follows, heres[index])
				if (through.to !== null || move.to === null) return through
				return this.#movedOff(move.to, through, op, unseen, heres[index], { ...emptied, before: [...emptied.before, ...back, ...on.slice(0, index)] })
			}
			moves.set(key, returned.to === null ? { ...returned, undone: true } : on.reduce<OwnMove>(onward, returned))
		}
		this.#ops = this.#ops.filter((own) => !run.includes(own))
		if (!both) {
			const nameOf = (sheet: string) => read.sheets.find((s) => s.sheet === sheet)?.name ?? sheet
			const [theirsOn, oursOn] = [nameOf(winners[0].sheet), nameOf(ours[0].sheet)]
			const what = theirsOn === oursOn ? `its ${linesOf(ours[0])}` : `the ${linesOf(ours[0])} of ${oursOn}`
			notices.push(`Someone changed the ${linesOf(winners[0])} of ${theirsOn} at the same moment, so your change to ${what} was undone.`)
		}
		const sheets = new Set([...ours, ...winners].map((op) => op.sheet))
		const restored = both ? beyondOps(run, both[1], read) : []
		const madeFrom = winners.reduce<Spreadsheet>((state, op) => replayOp(state, op), run[0].before)
		return { sheets, to: winners[0].id, undo, again: both ? both[0] : null, restored, madeFrom }
	}

	/**
	 * Does own changes again on `spreadsheet` (what the text holds with ours taken out), as new own changes: they go
	 * out at the next send, and race like any other. What they made beyond what their ops say is written again where
	 * it lands, where nobody changed that place since (`Restored`).
	 * → KEY: a cell received after ours was first made (typed otherwise than what ours was made from: `typedChanged`)
	 *   never went through ours: it goes through them as on the agreed path (`throughChange`), its formula following
	 *   what it reads, or kept as typed. Shifted as copied, Basia's `=B2*10`, raced by Arthur's undo of Remove
	 *   duplicates that lost, read the duplicate it brought back (70) on his device until hers put it right. Its typist
	 *   is told on her own device, from the change and her edit (`#follow`, `carriedAlong`), never here.
	 * @param restored - what they made beyond their ops (`beyondOps`)
	 * @param madeFrom - what the first of them was made from, the winner's changes done on it (`Yielded.madeFrom`)
	 */
	#doAgain(ops: readonly LineOp[], spreadsheet: Spreadsheet, restored: readonly Restored[], madeFrom: Spreadsheet): Spreadsheet {
		let state = spreadsheet
		let since = typedSince(spreadsheet, madeFrom)
		for (const op of ops) {
			const replayed = followedSince(state, replayOp(state, op), op, since)
			const after = replayed.spreadsheet
			since = replayed.since
			const carried: SheetOp = { ...op, id: newId(), before: sheetHash(state), redo: true }
			this.#outbox.push(carried)
			this.#ops.push({ op: carried, before: state, after, send: null })
			state = after
		}
		const written = withRestored(state, restored)
		// (What the last of them made, as a later race reads it: what it wrote again included.)
		if (written !== state && ops.length) this.#ops.at(-1)!.after = written
		return written
	}

	/** Own edits on a sheet that can no longer be told apart: forgotten, and not moved. */
	#forgetSheet(sheet: string, moves?: Map<string, OwnMove>): void {
		for (const [key, cell] of this.#cells) {
			if (cell.sheet !== sheet) continue
			this.#cells.delete(key)
			moves?.delete(key)
		}
	}

	/** An own structural change: own edits follow it, and it goes out beside the text (see the section note). */
	#madeOp(previous: Spreadsheet, next: Spreadsheet, op: LineOp): void {
		if (op.kind === 'rows' && op.order.length > maxCarriedRows) {
			// Not carried, so a race with it can't be told: own edits on its sheet are left as merged.
			this.#forgetSheet(op.sheet)
			return
		}
		this.#carryOwn(op, previous)
		const carried: SheetOp = { ...op, id: newId(), before: sheetHash(previous) }
		this.#outbox.push(carried)
		this.#ops.push({ op: carried, before: previous, after: next, send: null })
		if (this.#ops.length > maxOps) this.#ops.shift()
	}

	/**
	 * Own edits, moved (and their formulas rewritten) as `op` moved their lines: dropped where it deleted them. Those
	 * on other sheets stay where they are, their formulas reading `op`'s sheet rewritten as the change rewrote them.
	 */
	#carryOwn(op: LineOp, sheets: Spreadsheet): void {
		this.#typedThrough(op, sheets)
		const carried = new Map<string, OwnCell>()
		for (const [key, cell] of this.#cells) {
			this.#cells.delete(key)
			const at = movedAddress(sheets, cell.sheet, cell.at, op)
			if (!at) continue
			const moved = (c: CellData | null) => (c ? movedCell(sheets, { ...c, sheet: cell.sheet, cell: cell.at }, op) : null)
			const edits = cell.edits.map((edit) => {
				const value = moved(edit.value)
				return { ...edit, value, line: value ? cellLine(value) : null, original: moved(edit.original) }
			})
			carried.set(cellKeyOf(cell.sheet, at), { sheet: cell.sheet, at, edits })
		}
		for (const [key, cell] of carried) this.#cells.set(key, cell)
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
		// (A style or number format set on an empty cell too: its line, passed over, loses something, which is said.)
		for (const { sheet, at, original, value } of changes) if (value && cellLine(value)) this.#typed.push({ sheet, at, value, before: original })
		this.#typed.splice(0, this.#typed.length - maxEdits)
	}

	/** The line a move leaves, where it really moves and that line was sent (see `Left`). */
	#leftBy(move: CellMove): Left | undefined {
		const sent = lastSent(this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits ?? [])
		const at = move.lineAt ?? move.from
		if (!move.line || sent?.send == null || move.to === at) return undefined
		return { at, line: move.line, send: sent.send }
	}

	/** Keeps one own edit (not sent yet), forgetting the oldest past `maxEdits`. */
	#record(sheet: string, at: string, original: CellData | null, value: CellData | null, left?: Left): void {
		const written = (cell: CellData | null) => (cell && cellLine(cell) ? cell : null)
		const edit: OwnEdit = { value: written(value), line: value ? cellLine(value) : null, original: written(original), send: null, order: this.#order++, ...(left ? { left } : {}) }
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

/**
 * What goes back for each record own changes made from `start` wrote, once they are taken out: the record as the
 * winner's changes made it from the same start (none where they deleted it).
 *
 * → GOTCHA: `withoutOwnLines` puts one back only where no line for the record is left, and that is the whole test.
 *   Where the winner wrote a line, it is in the text already. Where it didn't (it left the cell alone, OR moved in
 *   another whose line reads the same: a `z` moving up onto a `z`), ours, taken out, leaves none. A test of whether
 *   the winner moved the cell got that second case wrong and lost it.
 */
function restoredLines(start: Spreadsheet, winners: readonly SheetOp[], mine: ReadonlyMap<string, string | null>): Map<string, string> {
	const made = linesByRecord(winners.reduce<Spreadsheet>((s, op) => replayOp(s, op), start))
	const restore = new Map<string, string>()
	for (const key of mine.keys()) {
		const line = made.get(key)
		if (line) restore.set(key, line)
	}
	return restore
}

/**
 * @description What own changes made beyond what their ops say (`Restored`), each where it lands once the winner's
 * changes are done after them: the cells each change's `after` holds otherwise than its op alone makes from its
 * `before`, moved through the own changes after it and the winner's. One whose place a later change deletes is gone.
 * → KEY: a redo's content is what its op makes, so it has none of these; an undo's comes from history. Measured at
 *   7e624b80: an undo of Remove duplicates, of a row delete or of a column delete that lost a race brought nothing
 *   back, on both devices and without a word; a redo of any kind, or an undo of a sort, lost nothing.
 * @param run - the own changes, oldest first, each with the spreadsheet it was made from and what it made
 * @param winners - the winner's changes, as done after ours (`transformRuns`)
 * @param sheets - the spreadsheet whose sheets (their ids and names) the changes are done among
 */
function beyondOps(run: readonly OwnOp[], winners: readonly LineOp[], sheets: Spreadsheet): Restored[] {
	const restored: Restored[] = []
	run.forEach((own, index) => {
		const made = new Map(own.after.cells.map((cell) => [cellKeyOf(cell.sheet, cell.cell), cell]))
		const alone = new Map(replayOp(own.before, own.op).cells.map((cell) => [cellKeyOf(cell.sheet, cell.cell), cell]))
		const later = [...run.slice(index + 1).map((next) => next.op), ...winners]
		for (const key of new Set([...made.keys(), ...alone.keys()])) {
			const [cell, plain] = [made.get(key) ?? null, alone.get(key) ?? null]
			// (Only what differs: the rest, written again, would be written over itself.)
			if (sameCell(cell, plain)) continue
			const { sheet, cell: at } = cell ?? plain!
			const landed = later.reduce<Restored | null>((place, op) => place && movedTo(place, op, sheets), { sheet, at, cell, plain })
			if (landed) restored.push(landed)
		}
	})
	return restored
}

/**
 * @description A restored cell (`Restored`) one change further: its place, and both what was made there and what the op
 * alone makes there, moved and rewritten as the change moves lines; null where it deletes the place.
 */
function movedTo(place: Restored, op: LineOp, sheets: Spreadsheet): Restored | null {
	const at = movedAddress(sheets, place.sheet, place.at, op)
	if (!at) return null
	const moved = (cell: CellData | null) => (cell ? movedCell(sheets, { ...cell, sheet: place.sheet, cell: place.at }, op) : null)
	return { sheet: place.sheet, at, cell: moved(place.cell), plain: moved(place.plain) }
}

/**
 * @description `spreadsheet` with what own changes made beyond their ops written again (`Restored`): each where its
 * place holds what the op alone makes there, so nobody changed it since; elsewhere what is there stays. Where someone
 * only restyled it since (the same typed inside other emphasis, or another style, number format or comment), what
 * own changes made is written in that look.
 * → KEY: a formula an undo followed, as one that arrived after its command (`arrivedThrough`), is such a cell. Only
 *   made bold by its typist since, the undo done again after a race it lost put it back as its op alone moves it, as
 *   copied: Basia's `=B2*10` in c's price became `**=B3*10**`, reading the duplicate a, on both devices, unsaid.
 * @returns the spreadsheet, the same one when nothing was written
 */
function withRestored(spreadsheet: Spreadsheet, restored: readonly Restored[]): Spreadsheet {
	let state = spreadsheet
	for (const { sheet, at, cell, plain } of restored) {
		const there = state.cells.find((shown) => shown.sheet === sheet && shown.cell === at) ?? null
		if (sameCell(there, cell)) continue
		const restyled = !!there?.input && !!plain?.input && !!cell?.input && !typedChanged(plain.input, there.input)
		if (!sameCell(there, plain) && !restyled) continue
		const written = restyled ? inTheirLook(there!, cell!) : cell
		const others = state.cells.filter((shown) => !(shown.sheet === sheet && shown.cell === at))
		state = { ...state, cells: written ? [...others, { ...written, sheet, cell: at }] : others }
	}
	return state
}

/**
 * @description What `cell` holds typed, in the look `there` has: inside its emphasis (`unwrapEmphasis`), with its
 * style, number format and comments (`withRestored`).
 * @param there - the cell as someone restyled it
 * @param cell - what own changes made there
 */
function inTheirLook(there: CellData, cell: CellData): CellData {
	const look = unwrapEmphasis(there.input!)
	const typed = unwrapEmphasis(cell.input!)
	return { ...there, input: `${there.input!.slice(0, look.start)}${cell.input!.slice(typed.start, typed.end)}${there.input!.slice(look.end)}` }
}

/**
 * @description An own edit and another change to the same cell, made at the same moment, where one changed only the
 * cell's look and the other only what was typed in it: the move writing both, the typed text in the other's look
 * (`inTheirLook`), kept as an own edit. Any other move as it is: `placeMoves` keeps theirs and ends this one, said.
 * → KEY: the coordinator's ruling (t3, Call 1 (a)): whichever way a race goes, her look goes onto their text. Before,
 *   one of the two ended, said, and which depended on the race's order: Arthur retyping D1 as Basia made it bold, each
 *   inserting a row, kept his `=B2*2` when his change to the rows won and her `**=B3*2**` when hers did.
 * → GOTCHA: "only" is checked on both sides. One that changed both (retyped and made bold) is a typed change whose
 *   look is lost if the other's text wins, so it ends, said, as before; and a look the other side changed as well is
 *   never written over.
 * → KEY: the other's text must be new here (`shownBefore`). `placeMoves` writes an edit only where the cell still
 *   holds what it replaced (`expected`), which proves `to` is the edit's record; written together, the cell holds
 *   something else, and nothing proves it. Where `to` is misjudged (three devices: the module's GOTCHA), the cell
 *   is another record's, holding text this device already showed. Review 2's probe (Arthur inserting a row and
 *   Carl deleting one at the same moment, as Basia made name5's B bold, 300 orders) had her bold go silently onto
 *   another record's text in 167 orders at d273490d (`**v4**` on name4), and in none with this: it reads order for
 *   order as with no look and text written together at all. The cost: what the other side made, retyped or only
 *   restyled, that says what some cell said before, in no more cells than before (counted in what arrived, the own
 *   lines left out: one that said it was cleared, retyped or deleted with its row in the same batch), is taken for
 *   another record's too. Nothing is combined, and the edit here ends, said, its text or its look lost: the safe way
 *   to be wrong (review 2's R-2).
 * @param move - an own edit's move, through what arrived
 * @param theirs - the text's spreadsheet, without the own lines (`Fix.theirs`)
 * @param shown - whether a cell says what one this device showed before the batch said (`shownBefore`)
 */
function lookAndTextMerged(move: OwnMove, theirs: Spreadsheet, shown: ShownBefore): OwnMove {
	const { expected, value } = move
	if (move.to === null || !expected?.input || !value?.input) return move
	const now = theirs.cells.find((cell) => cell.sheet === move.sheet && cell.cell === move.to)
	if (!now?.input || sameCell(now, expected) || sameCell(now, value)) return move
	const both = onlyRestyled(expected, value) && onlyRetyped(expected, now) ? inTheirLook(value, now) : onlyRetyped(expected, value) && onlyRestyled(expected, now) ? inTheirLook(now, value) : null
	if (!both || shown(move.sheet, now)) return move
	return { ...move, value: { ...both, sheet: move.sheet, cell: move.to }, expected: now }
}

/**
 * Whether a cell on `sheet` says what one this device showed before the arriving changes said, wherever it was, and
 * no more cells say it now than then: text this device already had, not text changed elsewhere at the same moment.
 */
type ShownBefore = (sheet: string, cell: CellData) => boolean

/**
 * @description Whether a cell says what one this device showed said, and says it in no more cells now (`ShownBefore`):
 * where `to` may be another record's (`lookAndTextMerged`, `endedNotices`). Each sheet's cells are counted once, when
 * first asked about.
 * → KEY: counted, not only looked for (review 2's R-2, R-3). Another record's cell, its text untouched, says it in as
 *   many cells as before. Text typed or restyled elsewhere at the same moment that happens to say what another cell
 *   says is one more: Basia's bold `No`, where D2 showed `**No**`, isn't another record's, and is written with
 *   Arthur's retyping. Taken as shown, it ended his text (told); and his bold, on her `**=B3*3**` where D2 showed it,
 *   was said not kept.
 * @param known - what this device showed before the arriving changes (`OwnChanges.#known`); none: nothing was
 * @param now - what arrived, without the own lines (`Fix.theirs`)
 * @returns the test (`ShownBefore`)
 */
function shownBefore(known: Spreadsheet | null, now: Spreadsheet): ShownBefore {
	const bySheet = new Map<string, { before: Map<string, number>; now: Map<string, number> }>()
	return (sheet, cell) => {
		if (!known) return false
		let counts = bySheet.get(sheet)
		if (!counts) {
			counts = { before: contentCounts(known, sheet), now: contentCounts(now, sheet) }
			bySheet.set(sheet, counts)
		}
		const line = contentLine(cell)
		const before = counts.before.get(line) ?? 0
		return before > 0 && (counts.now.get(line) ?? 0) <= before
	}
}

/** @description How many cells on `sheet` say each thing (`contentLine`), wherever each is. */
function contentCounts(spreadsheet: Spreadsheet, sheet: string): Map<string, number> {
	const counts = new Map<string, number>()
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheet) continue
		const line = contentLine(cell)
		counts.set(line, (counts.get(line) ?? 0) + 1)
	}
	return counts
}

/** What of an own edit a cell doesn't have now, by part, each counted only where the edit changed it (`missingOf`). */
interface Missing {
	/** What it typed, inside any emphasis. */
	text: boolean
	/** Its emphasis: bold, italic, strikethrough, highlight, Markdown round the input, which Copy carries with the text. */
	emphasis: boolean
	/** The rest of its look: a style, a number format (a comment's anchor too), none of which Copy carries. */
	styling: boolean
}

/**
 * @description What of an own edit is missing from a cell now: each part the edit changed (from `before` to `value`)
 * that the cell doesn't hold as the edit left it. A cell gone (`now` none) holds nothing.
 * → KEY: one judgement for both ways an own edit is said lost, `place()` and `lostOwn`: a look lost alone is never
 *   called text (the coordinator's lost-look wording (a)), and an edit missing nothing is never said lost at all.
 * @param before - what the edit replaced (none: an empty cell)
 * @param value - the cell as the edit left it
 * @param now - the cell it would be in, as it is now
 */
function missingOf(before: CellData | null | undefined, value: CellData, now: CellData | null | undefined): Missing {
	const lost = (part: (cell: CellData | null | undefined) => string) => part(value) !== part(before) && part(value) !== part(now)
	return { text: lost(typedPart), emphasis: lost(emphasisPart), styling: lost(stylingPart) }
}

/** @description What a cell holds typed: its input inside any emphasis (`unwrapEmphasis`); '' for none. */
function typedPart(cell: CellData | null | undefined): string {
	if (!cell?.input) return ''
	const { start, end } = unwrapEmphasis(cell.input)
	return cell.input.slice(start, end)
}

/** @description Whether two cells say the same, wherever each is (`contentLine`). */
function sameContent(a: CellData, b: CellData): boolean {
	return contentLine(a) === contentLine(b)
}

/** @description What a cell says, wherever it is: its line at one address (`cellLine`); '' for nothing. */
function contentLine(cell: CellData): string {
	return cellLine({ ...cell, sheet: '', cell: 'A1' }) ?? ''
}

/** @description A cell's emphasis: the Markdown round its input's text (`unwrapEmphasis`), before and after; '' for none. */
function emphasisPart(cell: CellData | null | undefined): string {
	if (!cell?.input) return ''
	const { start, end } = unwrapEmphasis(cell.input)
	return `${cell.input.slice(0, start)}|${cell.input.slice(end)}`
}

/** @description Everything of a cell's line but its input, as its line writes it (`cellLine`): '' for nothing. */
function stylingPart(cell: CellData | null | undefined): string {
	return (cell && cellLine({ ...cell, sheet: '', cell: 'A1', input: undefined })) ?? ''
}

/**
 * @description What the person is told of own edits `placeMoves` ended, in their order: one notice for each that lost
 * text (with the text to copy), and one for all those that lost only a look where their cell was changed elsewhere
 * (`lostLookNotice`). Nothing for one missing nothing: a look alone already on the cell around another's text (review
 * 2's D2-2), or nothing set at all.
 * → KEY: the coordinator's `place()` lost-look wording (a): a lost look is said as formatting, in that arm with the
 *   approved L1-L3 sentences ("also"), in each other arm with its own formatting tail. The text sentence of the
 *   changed-elsewhere arm keeps "at the same moment", as the live race's do.
 * → GOTCHA: a cell saying what one this device showed before the batch said, in no more cells (`shownBefore`), is not
 *   taken to hold any of the edit: it may be another record's, `to` misjudged (`lookAndTextMerged`). Taken as hers, a
 *   look alone found on another record's text already in that look was called placed (review 2's D2-2), and nobody
 *   told: review 2's probe with every record but name5 bold already left her bold lost, or her line on another
 *   record's row, unsaid in 246 of 300 orders; with this, in 23, the same orders as at 4c0cfe83, and the same way
 *   (the module's GOTCHA).
 * @param ended - the moves `placeMoves` ended
 * @param shown - what the view shows now (`placeMoves`'s spreadsheet)
 * @param sheetName - a sheet's name, by its id
 * @param before - whether a cell says what one this device showed before the batch said (`shownBefore`)
 */
function endedNotices(ended: readonly OwnMove[], shown: Spreadsheet, sheetName: (sheet: string) => string, before: ShownBefore): OwnNotice[] {
	const notices: OwnNotice[] = []
	const looks: string[] = []
	for (const move of ended) {
		if (!move.value || !cellLine(move.value)) continue
		const there = move.to === null ? null : shown.cells.find((cell) => cell.sheet === move.sheet && cell.cell === move.to)
		const now = there && !before(move.sheet, there) ? there : null
		const missing = missingOf(move.expected, move.value, now)
		if (!missing.text && !missing.emphasis && !missing.styling) continue
		// (Where it couldn't be put below, quoted and offered as she typed it, not as `value`: a change before this one in
		// the batch may have rewritten that.)
		const typed = (move.unplaced ? move.typed : undefined) ?? move.value.input
		const textLost = missing.text && !!typed
		const text = `your text wasn't saved: ${typed}`
		const tail = textLost ? text : `the formatting you set on ${move.from} wasn't kept`
		let message: string
		if (move.to !== null) {
			const at = `${sheetName(move.sheet)}!${move.to}`
			if (!textLost) {
				looks.push(at)
				continue
			}
			message = missing.styling ? lostTextAndLookNotice(at, typed!) : `${move.to} was changed elsewhere at the same moment, so ${text}`
		} else if (move.cleared) message = `${move.from} was cleared elsewhere at the same moment, so ${tail}`
		else if (move.undone) message = `${move.from} was on a row or column your undone change added, so ${tail}`
		else if (move.unplaced) message = unplacedNotice(move.from, textLost ? typed : undefined)
		else message = `The row or column of ${move.from} was deleted elsewhere at the same moment, so ${tail}`
		// (What the sentence quotes, its emphasis's Markdown and all, though the sentence may quote it without: pasted into
		// a cell, it comes back bold or italic as it was. Formatting alone has no text to offer.)
		notices.push(textLost ? { message, copy: typed } : { message })
	}
	if (looks.length) notices.push({ message: lostLookNotice(looks) })
	return notices
}

/** At most this many cells are named in one notice; the rest are counted (`lostLookNotice`). */
const namedCells = 5

/**
 * @description What the person is told of cells whose look alone they set was lost to another change of those cells
 * (approved L1, L2): one sentence for all, five named and the rest counted.
 * @param cells - each cell's address with its sheet's name (`Sheet 1!D1`), in order
 * @example lostLookNotice(['Sheet 1!D1']) // → "Sheet 1!D1 was also changed elsewhere, so the formatting you set on it wasn't kept."
 */
function lostLookNotice(cells: readonly string[]): string {
	if (cells.length === 1) return `${cells[0]} was also changed elsewhere, so the formatting you set on it wasn't kept.`
	const named = cells.slice(0, namedCells)
	const others = cells.length - named.length
	const which = others ? `${named.join(', ')} and ${others} other cell${others === 1 ? '' : 's'}` : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
	return `${which} were also changed elsewhere, so the formatting you set on them wasn't kept.`
}

/**
 * @description What the person is told of a cell where the text they typed was lost, and with it a style or number
 * format they set, which the text offered to copy doesn't carry (approved L3).
 * @param at - the cell's address with its sheet's name (`Sheet 1!D1`)
 * @param typed - the text, as typed
 */
function lostTextAndLookNotice(at: string, typed: string): string {
	return `${at} was also changed elsewhere, so neither your text nor the formatting you set on it was kept: ${typed}`
}

/** @description Whether `to` differs from `from` in its look alone (emphasis, a style, a number format): what was typed in it the same (`typedChanged`). */
function onlyRestyled(from: CellData, to: CellData): boolean {
	return !typedChanged(from.input, to.input)
}

/**
 * @description Whether `to` differs from `from` in what was typed in it alone: `to` in the look `from` has
 * (`inTheirLook`) is `to`. Both must hold an input.
 */
function onlyRetyped(from: CellData, to: CellData): boolean {
	return sameCell({ ...inTheirLook(from, to), sheet: to.sheet, cell: to.cell }, to)
}

/**
 * @description The cells `spreadsheet` holds that were typed otherwise than in `madeFrom` (`typedChanged`: inside any
 * emphasis), by `cellKeyOf`: received after a change was first made from `madeFrom`, so never through it.
 */
function typedSince(spreadsheet: Spreadsheet, madeFrom: Spreadsheet): Set<string> {
	const was = new Map(madeFrom.cells.map((cell) => [cellKeyOf(cell.sheet, cell.cell), cell.input]))
	return new Set(spreadsheet.cells.filter((cell) => typedChanged(was.get(cellKeyOf(cell.sheet, cell.cell)), cell.input)).map((cell) => cellKeyOf(cell.sheet, cell.cell)))
}

/**
 * @description `after` (`op` replayed on `before`, every cell moved as copied) with the cells in `since` taken through
 * `op` as typed after it was first made (`throughChange`): where they land, each as it follows or is kept.
 * @param since - by `cellKeyOf` in `before`: the cells received after the change was first made
 * @returns the spreadsheet, and those cells by where they are now (one `op` deleted is gone)
 */
function followedSince(before: Spreadsheet, after: Spreadsheet, op: LineOp, since: ReadonlySet<string>): { spreadsheet: Spreadsheet; since: Set<string> } {
	const landed = new Map<string, CellData>()
	for (const cell of before.cells) {
		if (!since.has(cellKeyOf(cell.sheet, cell.cell))) continue
		const through = throughChange(before, cell, op, true).cell
		if (through) landed.set(cellKeyOf(through.sheet, through.cell), through)
	}
	if (!landed.size) return { spreadsheet: after, since: new Set() }
	const cells = after.cells.map((cell) => landed.get(cellKeyOf(cell.sheet, cell.cell)) ?? cell)
	return { spreadsheet: { ...after, cells }, since: new Set(landed.keys()) }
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
 * @description Every line the note's block holds for some records, trimmed, by record (`lineKey`): a record with two is
 * shown by the first (`arrived`'s `beside`).
 * @param keys - the records, by `cellRecordKey`
 */
function blockLinesAt(text: string, keys: ReadonlySet<string>): Map<string, string[]> {
	const lines = new Map<string, string[]>()
	for (const line of readSheetNote(text).block?.source.split('\n') ?? []) {
		// (Most lines aren't one of these: their JSON isn't read.)
		if (![...keys].some((key) => line.includes(`"cell":"${key.slice(key.lastIndexOf('!') + 1)}"`))) continue
		const key = lineKey(line)
		if (key && keys.has(key)) lines.set(key, [...(lines.get(key) ?? []), line.trim()])
	}
	return lines
}

/**
 * A move carried by `op`, whose author had its line: that line is where `op` moved it (`CellMove.lineAt`,
 * formulas and all, as it moved every line), and its record where `op` took it (`followed`).
 * → GOTCHA: where the line went is where its record went (a change done again on what its author had, own edit
 *   included), what the author has there is this edit: nothing else is expected there once its line is out.
 * → KEY: the author moved that line as `op` moves the cell (`authorsLine`): as its command moves lines, or following
 *   what it reads, as an undo or redo takes a cell that arrived after its command was first made, and as a change done
 *   again by the loser of a race (`#doAgain`) takes one it received after it was first made. A later own edit of it,
 *   not sent yet, goes the same way: Basia's `=B2*10`, received, then only made bold while Arthur's undo of Remove
 *   duplicates held, was shifted as copied to read the duplicate a, and, looked for so, never found and ended "changed
 *   elsewhere": 0.6.0 to 0.6.1.
 * @param follows - the value's formula never went through `op` (`followed`)
 * @param lines - what holds the author's lines where `op` leaves them (`authorsLine`): the text, own lines its author
 *   hadn't received taken out (`OwnChanges.#authorsLines`)
 */
function carriedAlong(move: OwnMove, op: LineOp, read: Spreadsheet, follows = false, lines: Spreadsheet = read): OwnMove {
	const at = move.lineAt ?? move.from
	const now = movedAddress(read, move.sheet, at, op)
	const was = move.line ? (JSON.parse(move.line) as CellData) : null
	const authors = now && was ? authorsLine(read, { ...was, sheet: move.sheet, cell: at }, op, lines) : null
	const line = authors && was ? cellLine(authors.cell ?? was) : null
	const carried = { ...followed(move, op, read, follows || !!authors?.followed, lines), lineAt: now ?? at, line }
	return now !== null && now === carried.to ? { ...carried, expected: null } : carried
}

/**
 * @description How `op`'s author moved a line they had (`carriedAlong`; what an own edit replaced, `followed`), and what
 * they made of it: as `op`'s command moves lines (a sort's formulas shifted as when copied), or its formula following
 * the cells it reads, as an undo or redo takes a cell that arrived after its command was first made (`arrivedThrough`).
 * This device can't tell which `op` is (a `SheetOp` says neither), so the text decides: followed where it holds the
 * line so there, and the two differ.
 * @param read - the text's spreadsheet, `op` done: its sheets' ids and names
 * @param was - the line, at its address before `op`
 * @param lines - what holds the author's lines where `op` leaves them (`read` on the agreed path; in a race this device
 *   lost, the text with ours taken out, `#yieldRun`'s `landing`); null: always as its command moves lines
 * @returns the line as its author made it (null where `op` deletes it), and whether it followed
 */
function authorsLine(read: Spreadsheet, was: CellData, op: LineOp, lines: Spreadsheet | null = read): { cell: CellData | null; followed: boolean } {
	const copied = movedCell(read, was, op)
	if (!lines) return { cell: copied, followed: false }
	const through = throughChange(read, was, op, true)
	const there = copied && lines.cells.find((cell) => cell.sheet === copied.sheet && cell.cell === copied.cell)
	const followedThere = !through.apart && !!through.cell && !sameCell(through.cell, copied) && sameCell(there, through.cell)
	return followedThere ? { cell: through.cell, followed: true } : { cell: copied, followed: false }
}

/**
 * A move carried one change further: to where `op` took its record, its value and what's expected there rewritten
 * by it. A record `op` deleted keeps the value as it was, for the notice that names it.
 * → KEY: what's expected there is the author's line, which `op` moved as its command moves lines (a sort's formulas
 *   shifted as when copied). So is the value whose formula went through the command as it was made, or had been
 *   received by `op`'s author. One typed here that `op`'s author never had (`follows`) never went through it: its
 *   references follow the cells they read (`followedCell`), or, where they have nowhere to follow to, it is kept as
 *   typed, said (`OwnMove.apart`). Shifted as copied, Basia's `=B2*10` in c's price, typed while holding for an undo
 *   of Remove duplicates, read the duplicate the undo brought back, on every device and without a word (0.6.0 to 0.6.1).
 * → KEY: what's expected there, the cell the edit replaced, is as the author moved it (`authorsLine`): an undo or redo
 *   follows one that arrived after its command was first made. Then the edit, one only restyling it, follows too, and
 *   finds it. Expected as copied, Basia's `=B2*10`, received, then only made bold as Arthur undid Remove duplicates,
 *   wasn't found, and ended "changed elsewhere", its notice and Copy offering `**=B3*10**`, which reads the duplicate.
 * @param follows - the value's formula never went through `op` (`OwnChanges.#neverThrough`)
 * @param lines - what holds the author's lines where `op` leaves them (`authorsLine`); null: as its command moves lines
 */
function followed(move: OwnMove, op: LineOp, read: Spreadsheet, follows = false, lines: Spreadsheet | null = read): OwnMove {
	if (move.to === null) return move
	const from = move.to
	const to = movedAddress(read, move.sheet, from, op)
	if (to === null) return { ...move, to }
	const here = (cell: CellData) => ({ ...cell, sheet: move.sheet, cell: from })
	const moved = (cell: CellData | null) => (cell ? movedCell(read, here(cell), op) : null)
	const expected = move.expected ? authorsLine(read, here(move.expected), op, lines) : { cell: null, followed: false }
	const through = move.value ? throughChange(read, here(move.value), op, follows || expected.followed) : { cell: null, apart: false }
	const kept = through.apart ? { value: through.cell, apart: true as const } : { value: through.cell }
	return { ...move, to, ...kept, expected: expected.cell, ...(move.mine ? { mine: move.mine.map(moved) } : {}) }
}

/**
 * @description Where `op` takes a cell typed elsewhere, and what it makes of it: the one judgement for an own edit an
 * arriving change's author never had (`followed`, on the agreed path and in a race), and for a cell a change done
 * again received after it was first made (`#doAgain`); and, at rest, for a cell that arrived from elsewhere taken
 * through an undo or redo (`entryThrough`, arrived-cells.ts), a cut and paste's included. One that went through the
 * change's command (`follows` false) moves as the command moves lines, a sort's formulas shifted as when copied, a
 * cut's references to the moved cells following them (`movedCell`). One that never did has
 * its references follow the cells they read (`followedCell`); where they have nowhere to follow to (a range whose
 * rows `op` scatters or reorders, a cell it deletes, a range over some of the cells a cut moves or any its paste
 * replaces), it is kept as typed where its record went (`apart`).
 * @param sheets - the spreadsheet whose sheets (their ids and names) the change is done among
 * @param cell - the cell, at its address before `op`
 * @param follows - it never went through the change's command
 * @returns the cell (null where `op` deletes it), and whether it was kept as typed
 */
export function throughChange(sheets: Spreadsheet, cell: CellData, op: CellChange, follows: boolean): { cell: CellData | null; apart: boolean } {
	const moved = movedCell(sheets, cell, op)
	if (!follows || !moved) return { cell: moved, apart: false }
	const followed = followedCell(sheets, cell, op)
	return followed === readsApart ? { cell: { ...moved, input: cell.input }, apart: true } : { cell: followed, apart: false }
}

/**
 * @description What the person is told of formulas they typed that an arriving change left with nowhere to follow
 * the cells they read (`OwnMove.apart`): kept as typed, to check. Several at once in one sentence.
 * → GOTCHA: never "an undo" or "a redo": this device can't tell an arriving step from a command (a `SheetOp` says
 *   neither). "At the same moment" is true here: each was typed before the change reached this device.
 * @param formulas - each as typed (quoted without its emphasis's Markdown), and where it is now (`Sheet 1!C4`)
 */
function apartNotice(formulas: readonly { input: string; at: string }[]): string {
	const one = formulas.length === 1
	const listed = formulas.map(({ input, at }) => `${at} (${quoted(input)})`)
	const which = one ? listed[0] : `${listed.slice(0, -1).join(', ')} and ${listed.at(-1)}`
	const reads = one ? 'it reads' : 'they read'
	return `The formula${one ? '' : 's'} you typed at ${which} can't be rewritten to keep reading the cells you meant: a change to the rows made at the same moment moved or took away cells ${reads}. Check ${one ? 'it' : 'them'}.`
}

/**
 * @description What the person is told of an edit they made in a row an arriving change emptied (`OwnMove.movedOff`):
 * where it is now, as it is there. Never "deleted": the row is still there, the change put another record in it or left
 * it empty. A formula kept as typed there, its references having nowhere to follow to (`OwnMove.apart`), is said in the
 * same notice, as `apartNotice` says it: one edit, one notice. One rewritten to keep reading its cells is quoted as
 * typed and as it is now (the coordinator's wording, 2026-12-20).
 * @param from - where it was made
 * @param to - where it is now
 * @param now - the text there now, its references followed (else it set only a style or number format)
 * @param apart - its formula is kept as typed, to check
 * @param typed - the text as typed (`OwnMove.typed`), where known
 */
function movedOffNotice(from: string, to: string, now: string | undefined, apart = false, typed?: string): string {
	const lead = 'A change to the rows made at the same moment left no place for'
	if (now && apart) return `${lead} the formula you typed in ${from}, so it was put in ${to}, but it can't be rewritten to keep reading the cells you meant: that change moved or took away cells it reads. Check it: ${quoted(now)}`
	if (now && typed !== undefined && typed !== now) return `${lead} the formula you typed in ${from} (${quoted(typed)}), so it was put in ${to}, rewritten to keep reading the cells you meant: ${quoted(now)}`
	const what = now ? `what you typed in ${from}, so it was put in ${to}: ${quoted(now)}` : `the formatting you set on ${from}, so it was put on ${to}.`
	return `${lead} ${what}`
}

/**
 * @description What the person is told of an edit they made in a row an arriving change to the rows discarded, where
 * it couldn't be put below (`OwnMove.unplaced`). Never "deleted": the row is still there.
 * @param from - where it was made
 * @param typed - the text as typed (`OwnMove.typed`), if any (else it set only a style or number format): never as a
 *   change before this one in the batch rewrote it
 */
function unplacedNotice(from: string, typed: string | undefined): string {
	const what = typed ? `what you typed in ${from}, so it wasn't saved: ${quoted(typed)}` : `the formatting you set on ${from}, so it wasn't kept.`
	return `A change to the rows made at the same moment took the place of ${what}`
}

/**
 * @description What a notice quotes of an input: the text inside any emphasis round it, as its cell shows it
 * (`unwrapEmphasis`). Bold and italic are Markdown in the input (`**=SUM(B2:B3)**`), which a person never typed as such.
 */
function quoted(input: string): string {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}
