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
	→ NOTE: a draft (a cell being typed in, not committed) still follows rule v5 (`line-shift.ts`) when a change
	  arrives, with or without these.
*/

import { hasSheet } from './edit'
import { cellLine, cellRecordKey, parseSheet, readSheetNote } from './format'
import { inverseOp, transformRuns } from './line-transform'
import type { CellData, Spreadsheet } from './model'
import { placeMoves, withoutOwnLines, type CellMove, type Undo } from './op-rebase'
import { linesByRecord, movedAddress, movedCell, replayOp, sameCell, sheetHash } from './op-replay'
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
	moves: CellMove[]
	/** What to tell the person besides (a change undone, a sheet to check): none of it loses text. */
	notices: string[]
}

/**
 * Something to tell the person of their own edits (`OwnChanges.place`, `OwnChanges.lostOwn`), and, where it says text
 * they typed wasn't saved, that text apart (`copy`), whole and as typed, so the notice can offer it to copy
 * (`sheetNotice`). Formatting lost has no text: it has none.
 */
export interface OwnNotice extends NoticeOptions {
	/** The sentence, without "Oxidian: ", which the notice adds. */
	message: string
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
}

/** A new random id. */
const newId = () => Math.random().toString(36).slice(2, 12)

/** The key of a cell's own edits. */
const cellKeyOf = (sheet: string, at: string) => `${sheet}!${at}`

/** A race, as `OwnChanges.#races` remembers it: the first own change raced, and the other change's author. */
const raceKey = (run: readonly { op: SheetOp }[], author: string) => `${run[0].op.id}|${author}`

/** "rows" or "columns": what a change moved. */
export const linesOf = (op: LineOp) => (op.kind === 'rows' || op.axis === 'row' ? 'rows' : 'columns')

/** This device's recent changes to one live spreadsheet, and what another device's structural change does to them. */
export class OwnChanges {
	/**
	 * The view threw, and isn't read and written again yet (`LiveTextView.failing`): several changes of rows may have come
	 * since this device last sent, so an own edit moved for the first is moved again before its move went out.
	 * → NOTE: then alone, for now. Coming back from offline can bring several too, and the value then stands twice (as up to
	 *   0.9.6): that wants a cure of its own, as it changes what people see where nothing threw.
	 */
	recovering = false
	/** What the next change is made from: the spreadsheet as the view last had it. */
	#known: Spreadsheet | null = null
	/** Own cell edits, by `cellKeyOf`. */
	#cells = new Map<string, OwnCell>()
	/**
	 * Text typed here lately, the newest last (`maxEdits` kept), each in the cell it is in now (followed through every
	 * structural change, own or arriving): what `lostOwn` knows for this device's own. Apart from `#cells`, which
	 * forgets an edit another device's structural change moved.
	 */
	#typed: { sheet: string; at: string; input: string }[] = []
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
	 * Another device took `line` out, or wrote over it, as a value that lost to one written at the same moment
	 * (`LostLine`): when this device typed that text lately on that sheet (`#typed`) and its cell (followed to where
	 * it is now) no longer holds it in `text` (what this device has, what came with it taken in), what to tell the
	 * person, once, with that text to copy; else null. Of several such, the one in the cell the line names.
	 * → KEY: 0.8.0's own rule and words, and so are those of `place` (coordinator, 2026-12-22): a look lost alone said as
	 *   formatting, or not said where nothing of it was missing, left other losses unsaid.
	 * → GOTCHA: the line names the cell as the other device had it, which a structural change between the two may
	 *   move (one that reached one of them and not yet the other): so the text decides, and the cell only between
	 *   several. The same text typed lately in two cells, both since taken out, may name the wrong one of them.
	 */
	lostOwn(line: string, text: string): OwnNotice | null {
		const lost = parseSheet(line).cells[0]
		if (!lost?.input) return null
		const cells = readSheetNote(text).spreadsheet.cells
		// (Where the race machinery still keeps the edit, its line is the surer place: `#typed` follows the changes as
		// they arrive, which a race done again reorders.)
		const kept = [...this.#cells.values()].map((cell) => cell.edits.at(-1)).filter((edit) => !!edit?.line && text.includes(edit.line))
		const holds = (typed: { sheet: string; at: string; input: string }) =>
			cells.some((cell) => cell.sheet === typed.sheet && cell.cell === typed.at && cell.input === typed.input) || kept.some((edit) => edit!.value?.sheet === typed.sheet && edit!.value.input === typed.input)
		const gone = this.#typed.filter((typed) => typed.sheet === lost.sheet && typed.input === lost.input && !holds(typed))
		const which = gone.find((typed) => typed.at === lost.cell) ?? gone[0]
		if (!which) return null
		this.#typed.splice(this.#typed.indexOf(which), 1)
		return { message: `${which.at} was changed elsewhere at the same moment, so your text wasn't saved: ${lost.input}`, copy: lost.input }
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
		const moves = new Map<string, CellMove>()
		const notices: string[] = []
		let yielded: Yielded | null = null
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
				yielded = this.#yieldRun(run, winners, unseen, read, moves, notices)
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
			for (const [key, cell] of this.#cells) this.#follow(key, cell, op, raced, unseen, read, moves)
		}
		const last = (move: CellMove) => this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits.at(-1)?.value
		// → NOTE: one left where it was, as it was, isn't placed, as in 0.8.0: where the author's line for its cell is in the
		//   text too, both stay there, the first shown and the other hidden, and nobody is told which edit that lost.
		const wanted = [...moves.values()].filter((move) => move.again || move.to !== move.from || !sameCell(move.value, last(move)))
		if (!wanted.length && !yielded && !notices.length) return null
		// (Each moves, its line found or written over; one whose line someone cleared ends, told of: `withoutOwnLines`.)
		const { spreadsheet, cleared } = withoutOwnLines(text, wanted, yielded?.undo ?? null)
		const theirs = yielded?.again ? this.#doAgain(yielded.again, spreadsheet) : spreadsheet
		// (After own changes done again: the winner, holding what arrived until now, then takes all of it in at once.)
		if (yielded) this.#outbox.push({ kind: 'answer', id: newId(), to: yielded.to })
		// (Not one written again (`again`): after a race whose later changes weren't followed, its line may be anywhere.)
		const ended = (move: CellMove) => cleared.includes(move) && !move.again
		return { theirs, moves: wanted.map((move) => (ended(move) ? { ...move, to: null, cleared: true } : move)), notices }
	}

	/**
	 * Writes a fix's moves into what the view is about to show (`placeMoves`), and keeps the moved edits as own edits
	 * at their new places, to go out with the next send.
	 * @param next - what the view would show: `fix.theirs`, with its unsent changes merged in
	 * @returns what to show, and what to tell the person: with the text each edit that ended had typed, to copy
	 */
	place(fix: Fix, next: Spreadsheet): { spreadsheet: Spreadsheet; notices: OwnNotice[] } {
		const done = placeMoves(next, fix.theirs, fix.moves)
		const left = new Map(done.moved.map((move) => [move, this.#leftBy(move)]))
		for (const move of [...done.moved, ...done.lost]) this.#cells.delete(cellKeyOf(move.sheet, move.from))
		for (const move of done.moved) this.#record(move.sheet, move.to!, move.expected, move.value, left.get(move))
		const notices: OwnNotice[] = fix.notices.map((message) => ({ message }))
		for (const move of done.lost) {
			const typed = move.value?.input
			// (Something besides an address, with nothing typed: a style, a number format, a comment's anchor.)
			const tail = typed ? `your text wasn't saved: ${typed}` : move.value && cellLine(move.value) ? `the formatting you set on ${move.from} wasn't kept` : null
			if (!tail) continue
			// (By the name it had here: it is gone from what is shown next. Seen gone before this, by whoever's hand: no news.)
			const gone = !hasSheet(next, move.sheet)
			const tab = this.#known?.sheets.find(({ sheet }) => sheet === move.sheet)?.name
			if (gone && tab === undefined) continue
			let message: string
			if (gone) message = `The tab “${tab}” was deleted elsewhere, so ${typed ? `your text in it wasn't saved: ${typed}` : tail}`
			else if (move.to !== null) message = `${move.to} was changed elsewhere at the same moment, so ${tail}`
			else if (move.cleared) message = `${move.from} was cleared elsewhere at the same moment, so ${tail}`
			else if (move.undone) message = `${move.from} was on a row or column your undone change added, so ${tail}`
			else message = `The row or column of ${move.from} was deleted elsewhere at the same moment, so ${tail}`
			// (Copied with its emphasis's Markdown and all: pasted into a cell, it comes back bold or italic as it was.)
			notices.push(typed ? { message, copy: typed } : { message })
		}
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
	 * One cell's own edits, through one arriving change: followed to where it took their record when its author
	 * hadn't received them, else (moved along with everything else) forgotten if it moved them.
	 * @param raced - the sends of ours to follow it with: those its author hadn't received, or more (`#won`)
	 * @param unseen - the sends of ours its author hadn't received: one it had, it moved with every other line
	 *   (`carriedAlong`), whether or not the edit follows it
	 */
	#follow(key: string, cell: OwnCell, op: LineOp, raced: number, unseen: number, read: Spreadsheet, moves: Map<string, CellMove>): void {
		const first = cell.edits.findIndex((edit) => this.#raced(edit.send, raced))
		const started = moves.get(key)
		if (first === -1) {
			// Its author had them, and moved their line with every other. After an earlier change in this batch that
			// hadn't (a move begun), the move goes on from where that put the line, as well as to where its record went.
			if (started) {
				moves.set(key, carriedAlong(started, op, read))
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
		const move = (had ? carriedAlong : followed)(started ?? this.#moveOf(cell, first), op, read)
		moves.set(key, { ...move, ...this.#copyOf(cell, op, unseen, read, move) })
	}

	/**
	 * Where `op`'s author, who had the line an own edit left when it moved (`Left`) but not the move, put a copy of
	 * it: to be taken out with the edit's own line. While `recovering`, a copy an earlier change made is taken to be
	 * moved on by this one, as it was.
	 */
	#copyOf(cell: OwnCell, op: LineOp, unseen: number, read: Spreadsheet, move: CellMove): Pick<CellMove, 'copies'> {
		const left = cell.edits.at(-1)?.left
		if (!left || this.#raced(left.send, unseen)) return {}
		const [stay, go] = this.recovering && move.copies ? [[], move.copies] : [move.copies ?? [], [left]]
		const moved = go.flatMap((copy) => {
			const at = movedAddress(read, cell.sheet, copy.at, op)
			const copied = at ? movedCell(read, { ...(JSON.parse(copy.line) as CellData), sheet: cell.sheet, cell: copy.at }, op) : null
			const line = copied ? cellLine(copied) : null
			return at && line ? [{ at, line }] : []
		})
		return { copies: [...stay, ...moved] }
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
	#reassert(unseen: number, read: Spreadsheet, moves: Map<string, CellMove>): void {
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
	#yieldRun(run: OwnOp[], winners: SheetOp[], unseen: number, read: Spreadsheet, moves: Map<string, CellMove>, notices: string[]): Yielded {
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
		for (const [key, cell] of this.#cells) {
			const first = cell.edits.findIndex((edit) => this.#raced(edit.send, unseen))
			if (first === -1) {
				this.#cells.delete(key)
				moves.delete(key)
				continue
			}
			const returned = back.reduce<CellMove>((move, op) => followed(move, op, read), { ...this.#moveOf(cell, first), again: true })
			moves.set(key, returned.to === null ? { ...returned, undone: true } : on.reduce<CellMove>((move, op) => followed(move, op, read), returned))
			// (Its line is taken out as a move; where nothing is left, the winner's goes back.)
			mine.set(cellRecordKey(cell.sheet, cell.at), null)
		}
		this.#ops = this.#ops.filter((own) => !run.includes(own))
		if (!both) {
			const nameOf = (sheet: string) => read.sheets.find((s) => s.sheet === sheet)?.name ?? sheet
			const [theirsOn, oursOn] = [nameOf(winners[0].sheet), nameOf(ours[0].sheet)]
			const what = theirsOn === oursOn ? `its ${linesOf(ours[0])}` : `the ${linesOf(ours[0])} of ${oursOn}`
			notices.push(`Someone changed the ${linesOf(winners[0])} of ${theirsOn} at the same moment, so your change to ${what} was undone.`)
		}
		const sheets = new Set([...ours, ...winners].map((op) => op.sheet))
		return { sheets, to: winners[0].id, undo: { mine, restore: restoredLines(run[0].before, winners, mine, read) }, again: both ? both[0] : null }
	}

	/**
	 * Does own changes again on `spreadsheet` (what the text holds with ours taken out), as new own changes: they go
	 * out at the next send, and race like any other. One on a tab that is gone isn't done: there is nothing left to change.
	 * → GOTCHA: from their ops alone: an undo's content comes from history, never from its op, so what one brought back
	 *   (the row or column a delete took, the duplicate Remove duplicates took) is gone after a race it lost, on both
	 *   devices, and nobody is told. Nor is anyone told of a formula typed after the command, which the undo took along
	 *   so that it kept reading its cells: done again, it moves as copied, and may read the row left empty. Repairs of
	 *   both were tried on the way to 0.6.1 and taken out again, each having cost more than it mended:
	 *   `fix/sheets-races-later`.
	 */
	#doAgain(ops: readonly LineOp[], spreadsheet: Spreadsheet): Spreadsheet {
		let state = spreadsheet
		for (const op of ops) {
			if (!hasSheet(state, op.sheet)) continue
			const after = replayOp(state, op)
			const carried: SheetOp = { ...op, id: newId(), before: sheetHash(state), redo: true }
			this.#outbox.push(carried)
			this.#ops.push({ op: carried, before: state, after, send: null })
			state = after
		}
		return state
	}

	/** Own edits on a sheet that can no longer be told apart: forgotten, and not moved. */
	#forgetSheet(sheet: string, moves?: Map<string, CellMove>): void {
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
		for (const { sheet, at, value } of changes) if (value?.input) this.#typed.push({ sheet, at, input: value.input })
		this.#typed.splice(0, this.#typed.length - maxEdits)
	}

	/**
	 * The line a move leaves, where it really moves and that line was sent (see `Left`). While `recovering`, one not sent
	 * since it last moved still leaves the line it left then, wherever that is now.
	 */
	#leftBy(move: CellMove): Left | undefined {
		const edits = this.#cells.get(cellKeyOf(move.sheet, move.from))?.edits ?? []
		const sent = lastSent(edits)
		const before = edits.at(-1)?.left
		if (this.recovering && !sent && before) return { ...before, ...move.copies?.at(-1) }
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
 * winner's changes made it from the same start (none where they deleted it, or `read` hasn't got its tab: put back, a
 * line of a deleted tab would stay in the note, read by nobody).
 *
 * → GOTCHA: `withoutOwnLines` puts one back only where no line for the record is left, and that is the whole test.
 *   Where the winner wrote a line, it is in the text already. Where it didn't (it left the cell alone, OR moved in
 *   another whose line reads the same: a `z` moving up onto a `z`), ours, taken out, leaves none. A test of whether
 *   the winner moved the cell got that second case wrong and lost it.
 */
function restoredLines(start: Spreadsheet, winners: readonly SheetOp[], mine: ReadonlyMap<string, string | null>, read: Spreadsheet): Map<string, string> {
	const after = winners.reduce<Spreadsheet>((s, op) => replayOp(s, op), start)
	const there = (one: { sheet: string }) => hasSheet(read, one.sheet)
	const made = linesByRecord({ ...after, sheets: after.sheets.filter(there), cells: after.cells.filter(there), charts: after.charts.filter(there) })
	const restore = new Map<string, string>()
	for (const key of mine.keys()) {
		const line = made.get(key)
		if (line) restore.set(key, line)
	}
	return restore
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
 * A move carried by `op`, whose author had its line: that line is where `op` moved it (`CellMove.lineAt`,
 * formulas and all, as it moved every line), and its record where `op` took it (`followed`).
 * → GOTCHA: where the line went is where its record went (a change done again on what its author had, own edit
 *   included), what the author has there is this edit: nothing else is expected there once its line is out.
 */
function carriedAlong(move: CellMove, op: LineOp, read: Spreadsheet): CellMove {
	const at = move.lineAt ?? move.from
	const now = movedAddress(read, move.sheet, at, op)
	const was = move.line ? (JSON.parse(move.line) as CellData) : null
	const line = now && was ? cellLine(movedCell(read, { ...was, sheet: move.sheet, cell: at }, op) ?? was) : null
	const carried = { ...followed(move, op, read), lineAt: now ?? at, line }
	return now !== null && now === carried.to ? { ...carried, expected: null } : carried
}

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
	return { ...move, to, value: moved(move.value), expected: moved(move.expected), ...(move.mine ? { mine: move.mine.map(moved) } : {}) }
}
