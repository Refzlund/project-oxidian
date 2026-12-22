/*
	──────────────────────────────
	  Structural changes, agreed first
	──────────────────────────────
	Before a spreadsheet bound live takes a structural change (rows or columns inserted, deleted, moved or sorted)
	while others have it open, they agree it first: this device sends an INTENT beside the note's text; every other
	device that takes part sends everything it typed so far with an ACK, in one transaction, and from then on sends
	nothing until the change arrives (DONE) or is WITHDRAWN. Once every one of them answered, the change is made
	here, from a text holding all they had sent, and goes out with DONE. So no edit of a device that answered races
	it: each moves only its own edits not sent yet (`own-changes.ts`), and no line is moved by someone who doesn't
	own it. What it doesn't cover is in the GOTCHAs below.

	→ KEY: the entries ride the same `live-ops` array as structural changes (`LiveTextView.ops`), as ops whose
	  `kind` a device of an earlier version doesn't know: it hands them over, and `OwnChanges` passes over them
	  (`isSheetOp`, `isRaceAnswer`). Nothing in the note's format changes. They are numbered apart from the changes
	  (`SheetView.liveMomentary`), so somebody who was away finds the last ten changes, however many were agreed.
	→ KEY: who takes part is in the note's awareness (`sheetLive`): each device bound live advertises it, with
	  whether it may write. One present that may write and doesn't take part (an earlier version) would race the
	  change unknowingly: the change is refused, with a notice, rather than made racing (see the view).
	→ KEY: two intents at once: the lower client id goes first. The other device answers it, and its own intent
	  waits for that one's DONE and answer; its change is then made again, from what it has by then.
	→ KEY: a device that answered a change asks for none of its own until that one arrived (`answered`): its own
	  waits until then. Else three could each wait on the next (A for C's answer, C for B's change, B for A's),
	  as the stepped probe found: every wait is now for a lower client id, or for a change already answered.
	→ GOTCHA: a device that isn't present (offline) isn't waited for, nor one that didn't answer in time and from which
	  nothing came for `awayAfter` (`silence`, until it answers or asks again): the change is made without it, and what
	  it typed meanwhile meets the change later, through the race machinery as before (`own-changes.ts`). One heard
	  from sooner is there but slow: the change is refused, with a notice, rather than made racing what it sends.
	→ KEY: a device whose pane closes, or switches to another note, while holding stays bound until the change came
	  (or was withdrawn, or `holdWait` ran out), takes it in, then lets go (the view's `#agreedBeforeLeaving`).
	→ KEY: the others count answers by DEVICE (the note's awareness client), and every pane of a note on one device
	  shares that awareness. So what the device answered is kept for all its panes (`deviceAnswers`, one per
	  awareness): the first pane to answer an intent sends the device's one ACK, and every other pane, bound then or
	  later (a split opened while one holds: `adopt`), holds for that change too, from then on. A pane letting go while
	  it holds answers nothing itself (`leave`), but takes on what another pane answered meanwhile before it lets go
	  (the view's `#agreedBeforeLeaving`): its last send would race that change.
	→ GOTCHA: one that lets go at once while holding (sync stopping: the plugin unloading; the note closed under it)
	  sends what it typed meanwhile with its last send (the view's `liveLeaving`), racing the change it held for. If
	  that change lands first, an edit of a line it moved arrives at the line's old place, and its author is gone to
	  move it. So does a pane closed while holding whose `holdWait` ran out (the change never came).
*/

import type { Awareness } from 'y-protocols/awareness'

/** The awareness field a device bound live to a spreadsheet advertises (see the section note). */
export const sheetLiveField = 'sheetLive'

/** How long a device waits for every answer to its intent before giving its change up (with a notice). */
export const intentWait = 2500
/** How long a device holds its sends for a change it answered, before taking its author as gone. */
export const holdWait = 6000
/**
 * How long nothing must have come from one that didn't answer in time (its awareness, which y-protocols renews
 * every 15 s while it is connected) before it is taken as away; heard from sooner, it is there but slow.
 */
export const awayAfter = 20_000

/** What a device bound live to a spreadsheet advertises in the note's awareness. */
export interface SheetLiveState {
	/** It takes part in agreeing structural changes (this module); its version. */
	barrier: 1
	/** It may write the note (a reader's edits never reach anyone, so it races nothing). */
	writes: boolean
}

/** One entry of the agreement, beside the note's text. */
export type BarrierEntry =
	/** A structural change on `sheet` is about to be made by `client`, once everyone answered. */
	| { kind: 'intent'; id: string; sheet: string; client: number }
	/** `client` sent all it had, and holds what it types until `to` arrives (or is withdrawn). */
	| { kind: 'ack'; to: string; client: number }
	/** The change `to` names was made: it came in the same transaction. */
	| { kind: 'done'; to: string }
	/** The change `to` names won't be made. */
	| { kind: 'withdraw'; to: string }

/** Whether a value another device sent is an entry of the agreement. */
export function isBarrierEntry(value: unknown): value is BarrierEntry {
	const entry = value as Partial<Record<string, unknown>> | null
	if (typeof entry !== 'object' || entry === null) return false
	if (entry.kind === 'intent') return typeof entry.id === 'string' && typeof entry.sheet === 'string' && typeof entry.client === 'number'
	if (entry.kind === 'ack') return typeof entry.to === 'string' && typeof entry.client === 'number'
	return (entry.kind === 'done' || entry.kind === 'withdraw') && typeof entry.to === 'string'
}

/** The others with the note open, as its awareness has them. */
export interface Peers {
	/** Those that take part and may write: each must answer an intent. */
	capable: number[]
	/** Those that may write and don't take part: a change would race them unknowingly. */
	unable: number[]
}

/**
 * The others in `awareness`: who takes part (`sheetLive`), who may write without taking part, and who only reads
 * (left out: it races nothing).
 */
export function peersOf(awareness: Awareness): Peers {
	const capable: number[] = []
	const unable: number[] = []
	for (const [client, state] of awareness.getStates()) {
		if (client === awareness.clientID) continue
		const live = (state as Record<string, unknown>)[sheetLiveField] as Partial<SheetLiveState> | null | undefined
		if (live?.barrier === 1) {
			if (live.writes) capable.push(client)
		} else unable.push(client)
	}
	return { capable, unable }
}

/**
 * Others' changes one device answered on one note (its ACK sent, or going with a pane's next send) that haven't arrived
 * or been given up: their author's client, by id. Shared by every pane of the note there (see the section note).
 */
export type DeviceAnswers = Map<string, number>

/** What each note's panes on this device answered, by the note's awareness (one per device and note). */
const answersByNote = new WeakMap<Awareness, DeviceAnswers>()

/** What this device answered on the note whose awareness `awareness` is: the same map for every pane of the note. */
export function deviceAnswers(awareness: Awareness): DeviceAnswers {
	let answers = answersByNote.get(awareness)
	if (!answers) answersByNote.set(awareness, (answers = new Map()))
	return answers
}

/** This device's own change waiting for answers. */
interface Mine {
	id: string
	sheet: string
	/** The others still to answer. */
	waiting: Set<number>
	/** Every answer came: the change may be made. */
	ready: boolean
}

/** What arrived did to the agreement (`Barrier.arrived`). */
export interface BarrierStep {
	/** Every answer to this device's intent is in: make its change now. */
	ready: boolean
	/** The last change this device was holding its sends for arrived (or was withdrawn): it may send again. */
	released: boolean
	/**
	 * This pane holds for a change another pane of the device answered first, from now on (no answer of its own goes
	 * out): its wait for that one starts now.
	 */
	held: boolean
}

/** One pane's side of the agreement (see the section note): pure, the view keeps the timers. */
export class Barrier {
	#mine: Mine | null = null
	#outbox: BarrierEntry[] = []
	/** Intents answered whose answer went out with a send (or another pane's), by id: their author's client. */
	#holding = new Map<string, number>()
	/** Intents answered, their answer (or this pane's change, when another pane answered) not sent yet. */
	#answering = new Map<string, number>()
	/** Others' intents this device answers once its own change is made (its own goes first). */
	#deferred: BarrierEntry[] = []
	/** Letting the note go (`leave`). */
	#leaving = false
	/** Others that didn't answer an intent of this device's in time (`silence`): not waited for until they answer or ask. */
	#silent = new Set<number>()
	/** What the device answered, shared by its panes (see the section note). */
	readonly #device: DeviceAnswers
	/** During `arrived`: this pane took on a hold another pane of the device answered for (`BarrierStep.held`). */
	#held = false

	/**
	 * @param client - this device's client id in the note's awareness (orders two intents made at once)
	 * @param device - what the device answered, shared by every pane of the note there (`deviceAnswers`); a pane's own
	 *   by default
	 */
	constructor(
		readonly client: number,
		device: DeviceAnswers = new Map()
	) {
		this.#device = device
	}

	/**
	 * Takes on every change another pane of this device answered that this one doesn't hold for yet (bound while it
	 * holds, or letting go while it answered one: see the section note): it holds for them from now on, its wait for
	 * them starting now (the view keeps it).
	 * @returns whether it took any on
	 */
	adopt(): boolean {
		const before = this.#holding.size
		for (const [id, client] of this.#device) this.#holding.set(id, client)
		return this.#holding.size > before
	}

	/** This device's own change waiting for answers, or null. */
	get mine(): { id: string; sheet: string; ready: boolean } | null {
		return this.#mine
	}

	/** Those this device's intent still waits for. */
	get unanswered(): number[] {
		return [...(this.#mine?.waiting ?? [])]
	}

	/** Whether entries wait to go out with the next send. */
	get outgoing(): boolean {
		return this.#outbox.length > 0
	}

	/** Whether this device answered a change and holds its sends until it arrives. */
	get holding(): boolean {
		return this.#holding.size > 0
	}

	/**
	 * Whether this device answered a change that hasn't arrived yet (its answer sent or not). It asks for none of its
	 * own meanwhile: that one would wait for the change it answered, which may wait for this one's answer.
	 */
	get answered(): boolean {
		return this.#holding.size > 0 || this.#answering.size > 0
	}

	/**
	 * Starts agreeing a change on `sheet` with `peers` (see `peersOf`): its intent goes out with the next send.
	 * @returns its id
	 */
	ask(sheet: string, peers: readonly number[], id: string): string {
		const waiting = peers.filter((client) => !this.#silent.has(client))
		this.#mine = { id, sheet, waiting: new Set(waiting), ready: waiting.length === 0 }
		this.#outbox.push({ kind: 'intent', id, sheet, client: this.client })
		return id
	}

	/** Those that left (no longer in `present`) aren't waited for: whether every answer is now in. */
	present(present: readonly number[]): boolean {
		const mine = this.#mine
		if (!mine) return false
		for (const client of mine.waiting) if (!present.includes(client)) mine.waiting.delete(client)
		mine.ready ||= mine.waiting.size === 0
		return mine.ready
	}

	/** Other devices' entries arrived (anything else among them is passed over). */
	arrived(values: readonly unknown[]): BarrierStep {
		const wasHolding = this.answered
		this.#held = false
		for (const entry of values.filter(isBarrierEntry)) {
			if (entry.kind === 'intent' || entry.kind === 'ack') this.#silent.delete(entry.client)
			if (entry.kind === 'intent') this.#intent(entry)
			else if (entry.kind === 'ack') {
				if (this.#mine?.id === entry.to) this.#mine.waiting.delete(entry.client)
			} else {
				this.#holding.delete(entry.to)
				this.#answering.delete(entry.to)
				this.#device.delete(entry.to)
				this.#deferred = this.#deferred.filter((deferred) => deferred.kind !== 'intent' || deferred.id !== entry.to)
			}
		}
		const mine = this.#mine
		if (mine && !mine.ready && mine.waiting.size === 0) mine.ready = true
		return { ready: !!mine?.ready, released: wasHolding && !this.answered, held: this.#held }
	}

	/** Another device's intent: answered now, or once this device's own change went first (the lower id, or answered first). */
	#intent(entry: Extract<BarrierEntry, { kind: 'intent' }>): void {
		// (One that answered ours first holds for it: its own comes after ours, whatever the ids. One letting go answers
		// none: `leave`.)
		if (this.#leaving || (this.#mine && (this.client < entry.client || !this.#mine.waiting.has(entry.client)))) {
			this.#deferred.push(entry)
			return
		}
		this.#answer(entry.id, entry.client, true)
	}

	/**
	 * Answers an intent for this device: its one ACK, unless another pane of it answered already. This pane then holds
	 * for it as that one does: from now on (`holdNow`), or from its next send, which goes first (its change made: `end`).
	 */
	#answer(id: string, client: number, holdNow: boolean): void {
		// (Another pane's of this device: each pane answers it on its own, as before, and none takes it on for the device.
		// Taken on, the pane that asked would hold for its own change, whose DONE never comes back to it.)
		const shared = client !== this.client
		if (shared && this.#device.has(id)) {
			;(holdNow ? this.#holding : this.#answering).set(id, client)
			this.#held ||= holdNow
			return
		}
		if (shared) this.#device.set(id, client)
		this.#answering.set(id, client)
		this.#outbox.push({ kind: 'ack', to: id, client: this.client })
	}

	/** The entries to go out with the next send, in order. */
	take(): BarrierEntry[] {
		return this.#outbox.splice(0)
	}

	/**
	 * A send went out: answers taken before it went with it, and this device now holds its sends for those changes.
	 * @returns whether it holds for one it didn't before (its wait for that one starts now)
	 */
	sent(): boolean {
		const began = this.#answering.size > 0
		for (const [id, client] of this.#answering) this.#holding.set(id, client)
		this.#answering.clear()
		return began
	}

	/**
	 * No answer came in time from those this device's change still waits for: they are taken as away (not waited for
	 * again until they answer one, or ask), and the change may be made.
	 * @returns them
	 */
	silence(): number[] {
		const mine = this.#mine
		if (!mine) return []
		const quiet = [...mine.waiting]
		for (const client of quiet) this.#silent.add(client)
		mine.waiting.clear()
		mine.ready = true
		return quiet
	}

	/** This device's change was made (`done` goes out with it), or won't be (`withdraw`): others' waiting intents are answered. */
	end(made: boolean): void {
		const mine = this.#mine
		if (!mine) return
		this.#mine = null
		this.#outbox.push(made ? { kind: 'done', to: mine.id } : { kind: 'withdraw', to: mine.id })
		// (Letting go, it answers none: see `leave`. Its change goes out first, then its hold for those begins.)
		if (this.#leaving) return
		for (const deferred of this.#deferred.splice(0)) if (deferred.kind === 'intent') this.#answer(deferred.id, deferred.client, false)
	}

	/** The changes this device held its sends for never came (their author went away): it sends again. */
	stopHolding(): void {
		// (Given up for the device: a pane bound later doesn't take them on. Each pane holding gives up at its own wait.)
		for (const id of [...this.#holding.keys(), ...this.#answering.keys()]) this.#device.delete(id)
		this.#holding.clear()
		this.#answering.clear()
	}

	/** Whether this pane is letting the note go (`leave`): it asks for no change of its own either. */
	get leaving(): boolean {
		return this.#leaving
	}

	/**
	 * This pane is letting the note go: it answers no intent from now on, so it takes on no hold it must wait out.
	 * Its asker waits for it as for any other: until it is gone from the note's awareness (after its last text:
	 * `ViewBindings.unbind`), or another pane of the device that was bound when the intent arrived answers it (this
	 * one then takes that hold on: `adopt`), or `intentWait` runs out. A pane bound after the intent arrived never
	 * sees it (it was history at binding), so with only such panes left the asker waits out `intentWait` and is
	 * refused, with a notice.
	 */
	leave(): void {
		this.#leaving = true
	}

	/** Bound afresh, or let go: nothing is pending (what the device answered stays, for its other panes). */
	reset(): void {
		this.#leaving = false
		this.#mine = null
		this.#outbox = []
		this.#holding.clear()
		this.#answering.clear()
		this.#deferred = []
		this.#silent.clear()
	}
}
