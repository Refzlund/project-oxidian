/*
	──────────────────────────────
	   Undo and redo of calendar writes
	──────────────────────────────
	Every calendar write (add, move, save, delete, convert) is recorded here with its undo. The notice's Undo
	button takes back that write; Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z (Cmd on a Mac) step back and forth through
	them while a calendar view is the active tab.

	→ KEY: an undo hands back its own reversal (apply.ts `Undo`), so redo needs no record of its own. A write
	  that cannot be redone (one-way, or something else took its place since) just leaves the redo list empty.
	→ The keys act only when focus is not in a text field, so typing in the event editor or a view's search
	  keeps its own undo. A modal on top (the event editor) also keeps them.
	→ Runs are queued: a second Ctrl+Z pressed while the first is writing waits for it, so the steps never
	  interleave.
*/

import { Notice } from 'obsidian'
import type { Undo } from './apply'

/** One recorded write. */
interface Step {
	/** What was done, as the notice said it ("Deleted Gym."). */
	message: string
	/** Takes it back (or, on the redo list, does it again). */
	run: Undo
	/** The notice offering its Undo, hidden once the step runs from anywhere. */
	notice: Notice | null
}

/** How many writes the history keeps. */
const LIMIT = 50

/** The calendar's undo and redo lists, shared by every view and window. */
export class CalendarHistory {
	#undo: Step[] = []
	#redo: Step[] = []
	#queue: Promise<void> = Promise.resolve()

	/**
	 * @description Records a write that was just made, and offers its Undo in a notice. Clears what could be redone.
	 * @param message - what was done ("Moved Gym.")
	 */
	record(message: string, undo: Undo): void {
		const step: Step = { message, run: undo, notice: null }
		const fragment = createFragment()
		fragment.createSpan({ text: `${message} ` })
		const button = fragment.createEl('button', { text: 'Undo', cls: 'mod-cta' })
		step.notice = new Notice(fragment, 10_000)
		button.addEventListener('click', (event) => {
			event.stopPropagation()
			this.#enqueue(() => this.#runUndo(step, false))
		})
		this.#undo.push(step)
		if (this.#undo.length > LIMIT) this.#undo.shift()
		this.#redo = []
	}

	/** True when there is a write to take back. */
	get canUndo(): boolean {
		return this.#undo.length > 0
	}

	/** True when there is an undone write to do again. */
	get canRedo(): boolean {
		return this.#redo.length > 0
	}

	/** @description Takes back the latest write. Resolves once it is written. */
	undo(): Promise<void> {
		return this.#enqueue(async () => {
			const step = this.#undo.at(-1)
			if (step) await this.#runUndo(step, true)
		})
	}

	/** @description Does the latest undone write again. Resolves once it is written. */
	redo(): Promise<void> {
		return this.#enqueue(async () => {
			const step = this.#redo.pop()
			if (!step) return
			const undo = await this.#attempt('redo', step.message, step.run)
			if (undo) this.#undo.push({ message: step.message, run: undo, notice: null })
			new Notice(undo ? `Redone: ${plain(step.message)}` : `Could not redo ${plain(step.message)}`)
		})
	}

	/** Takes back one step, from the keys (`announce`) or from its notice's button. */
	async #runUndo(step: Step, announce: boolean): Promise<void> {
		const at = this.#undo.indexOf(step)
		// Already taken back from the other place.
		if (at < 0) return
		this.#undo.splice(at, 1)
		step.notice?.hide()
		const redo = await this.#attempt('undo', step.message, step.run)
		if (redo) this.#redo.push({ message: step.message, run: redo, notice: null })
		if (announce && redo !== null) new Notice(`Undone: ${plain(step.message)}`)
	}

	/**
	 * Runs an undo or redo, reporting a failure.
	 * @returns its reversal; undefined when it cannot be reversed; null when it failed
	 */
	async #attempt(what: 'undo' | 'redo', message: string, run: Undo): Promise<Undo | undefined | null> {
		try {
			return (await run()) ?? undefined
		} catch (error) {
			// REPORT: the undo is the person's way back, so its failure must be visible.
			console.error(`[Oxidian calendar] Could not ${what} "${message}"`, error)
			new Notice(`Could not ${what}: ${error instanceof Error ? error.message : String(error)}`)
			return null
		}
	}

	#enqueue(task: () => Promise<void>): Promise<void> {
		const next = this.#queue.then(task)
		// Each task reports its own failure (`#attempt`), so the queue only needs to keep going.
		this.#queue = next.catch(() => undefined)
		return next
	}
}

/** A notice's message without its closing full stop, to sit inside another sentence. */
const plain = (message: string) => message.replace(/\.$/, '')

/** The one history every calendar write records into. */
export const calendarHistory = new CalendarHistory()

/**
 * @description Records a calendar write and offers its Undo in a notice (and on Ctrl+Z).
 * @param message - what was done ("Moved Gym.")
 */
export function undoNotice(message: string, undo: Undo): void {
	calendarHistory.record(message, undo)
}

/** Which history key a keydown is: undo, redo, or neither. */
export function historyKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>, mac: boolean): 'undo' | 'redo' | null {
	const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
	if (!mod || event.altKey) return null
	const key = event.key.toLowerCase()
	if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
	if (key === 'y' && !event.shiftKey) return 'redo'
	return null
}

/** True when a keydown happens where text is typed, which keeps its own undo. */
function inTextField(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null
	if (!el || typeof el.closest !== 'function') return false
	return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

/**
 * @description The keydown handler for one window: Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z while a calendar view is
 * the active tab, nothing in a text field has focus and no modal is open.
 * @param calendarActive - whether the active tab in a window shows a calendar view
 * @param mac - Cmd rather than Ctrl (Platform.isMacOS)
 */
export function historyKeys(history: CalendarHistory, calendarActive: (doc: Document) => boolean, mac: boolean): (event: KeyboardEvent) => void {
	return (event) => {
		const which = historyKey(event, mac)
		if (!which || event.defaultPrevented || inTextField(event.target)) return
		const doc = (event.target as Node | null)?.ownerDocument ?? document
		if (doc.querySelector('.modal-container') || !calendarActive(doc)) return
		event.preventDefault()
		event.stopPropagation()
		void (which === 'undo' ? history.undo() : history.redo())
	}
}
