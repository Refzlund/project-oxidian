/*
	──────────────────────────────
	   Undo and redo of calendar writes
	──────────────────────────────
	Every calendar write (add, move, save, delete, convert) is recorded here with its undo. The notice's Undo
	button takes back that write; Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z (Cmd on a Mac) step back and forth through
	them while a calendar view is the active tab.

	→ KEY: an undo hands back its own reversal (apply.ts `Undo`), so redo needs no record of its own. An undo
	  that finds its note changed since REFUSES (apply.ts header), and the refusal is shown, from the keys and
	  from the button alike. A refusal the person can clear (a note now stands where one is to come back) keeps
	  the step, so the next Ctrl+Z tries it again; one no retry can mend drops it.
	→ The keys act only when focus is not in a text field, so typing in the event editor or a view's search
	  keeps its own undo. A modal on top (the event editor) also keeps them.
	→ Undo and redo are queued: a second Ctrl+Z pressed while the first is writing waits for it. A new write
	  is not queued (it is the person's own action), so one recorded while an undo runs clears the redo list
	  first, and that undo then leaves no redo behind it, as it would above the newer write.
*/

import { Notice, type Plugin, type Workspace } from 'obsidian'
import { PartlyRun, type Outcome, type Undo } from './apply'

/** One recorded write. */
interface Step {
	/** What was done, as the notice said it ("Deleted Gym."). */
	message: string
	/** Takes it back (or, on the redo list, does it again). */
	run: Undo
	/** The notice offering its Undo, hidden once the step has left the list. */
	notice: Notice | null
}

/**
 * How many writes the history keeps.
 * → GOTCHA: a step that falls off the end (the 51st write), or is lost when the plugin reloads, takes its undo
 *   with it. For a note deleted while the trash setting is "Permanently delete", that undo held the only copy
 *   of its text.
 */
const LIMIT = 50

/** What running a step did: its outcome, or a combined one that stopped part way (`PartlyRun`). */
type Ran = Outcome | { kind: 'partly'; redo: Undo; reason: string }

/** The calendar's undo and redo lists, shared by every view and window. */
export class CalendarHistory {
	#undo: Step[] = []
	#redo: Step[] = []
	#queue: Promise<void> = Promise.resolve()
	/** Counts recorded writes, so an undo that was running while one was recorded can tell. */
	#writes = 0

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
			void this.#enqueue(() => this.#run('undo', step, false))
		})
		this.#undo.push(step)
		if (this.#undo.length > LIMIT) this.#undo.shift()
		this.#redo = []
		this.#writes++
	}

	/** True when there is a write to take back. */
	get canUndo(): boolean {
		return this.#undo.length > 0
	}

	/** True when there is an undone write to do again. */
	get canRedo(): boolean {
		return this.#redo.length > 0
	}

	/** @description Takes back the latest write. Resolves once it is written (or refused). */
	undo(): Promise<void> {
		return this.#enqueue(async () => {
			const step = this.#undo.at(-1)
			if (step) await this.#run('undo', step, true)
		})
	}

	/** @description Does the latest undone write again. Resolves once it is written (or refused). */
	redo(): Promise<void> {
		return this.#enqueue(async () => {
			const step = this.#redo.at(-1)
			if (step) await this.#run('redo', step, true)
		})
	}

	/**
	 * Runs one step and moves it to the other list. A refusal the person can clear, or a failure, leaves it
	 * where it is, for another try. A combined step that could not put back a part it ran (`PartlyRun`) leaves
	 * too, as it can no longer run whole, and the part that ran is offered the other way.
	 * @param announce - say "Undone" when done: false for the notice's own button, which was the feedback
	 */
	async #run(what: 'undo' | 'redo', step: Step, announce: boolean): Promise<void> {
		const from = what === 'undo' ? this.#undo : this.#redo
		// Already run from the other place (the key, or the notice's button).
		if (!from.includes(step)) return
		const writes = this.#writes
		const outcome = await this.#attempt(what, step)
		if (!outcome) return

		const leaves = outcome.kind !== 'refused' || !outcome.refusal.retry
		if (leaves) {
			// Looked up again: a write recorded meanwhile can have replaced the redo list.
			const list = what === 'undo' ? this.#undo : this.#redo
			if (list.includes(step)) list.splice(list.indexOf(step), 1)
			step.notice?.hide()
		}

		if (outcome.kind === 'refused') {
			new Notice(`Could not ${what} ${plain(step.message)}: ${outcome.refusal.reason}`)
			return
		}
		const reversal: Step = { message: step.message, run: outcome.redo, notice: null }
		// A write recorded while this undo ran cleared the redo list; this redo would sit above it.
		const offered = what === 'redo' || writes === this.#writes
		if (what === 'redo') this.#undo.push(reversal)
		else if (offered) this.#redo.push(reversal)

		if (outcome.kind === 'partly') {
			const done = what === 'undo' ? 'undone' : 'redone'
			const parts = [`Could not ${what} ${plain(step.message)}: only part of it was ${done}.`, `Still ${done}: ${outcome.reason}`]
			if (offered) parts.push(what === 'undo' ? 'Redo does that part again.' : 'Undo takes that part back.')
			new Notice(parts.join(' '))
		} else if (announce) new Notice(`${what === 'undo' ? 'Undone' : 'Redone'}: ${plain(step.message)}`)
	}

	/**
	 * Runs an undo or redo, reporting a failure.
	 * @returns what it did, or null when it failed (shown here, once); a step that stopped part way is shown
	 *   by `#run`, which moves it
	 */
	async #attempt(what: 'undo' | 'redo', step: Step): Promise<Ran | null> {
		try {
			return await step.run.run()
		} catch (error) {
			// REPORT: the undo is the person's way back, so its failure must be visible.
			console.error(`[Oxidian calendar] Could not ${what} "${step.message}"`, error)
			if (error instanceof PartlyRun) return { kind: 'partly', redo: error.redo, reason: error.message }
			new Notice(`Could not ${what} ${plain(step.message)}: ${error instanceof Error ? error.message : String(error)}`)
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

/**
 * Which history key a keydown is: undo, redo, or neither. Mod (Cmd on a Mac, Ctrl elsewhere) and no other
 * modifier: Cmd+Ctrl+Z is not Cmd+Z.
 * → NOTE: Obsidian's `Keymap.isModifier(evt, 'Mod')` says only that Mod is held, not that nothing else is,
 *   so it would need the same second test spelled per platform; the two flags read plainer.
 */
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
	// `isContentEditable` covers every editable state ("", "true", "plaintext-only", inherited) and not a
	// `contenteditable="false"` island, which an attribute selector would each have to list.
	return el.isContentEditable || !!el.closest('input, textarea, select')
}

/**
 * @description Whether the active tab in a window IS a calendar: a Bases tab showing one of the calendar views.
 * A note with a base embedded in it is not, though it holds a calendar: Ctrl+Z there belongs to the note (and
 * to a Canvas, a card move).
 */
export function calendarActive(doc: Document): boolean {
	return !!doc.querySelector('.workspace-leaf.mod-active .workspace-leaf-content[data-type="bases"] .oxc-root')
}

/**
 * @description The keydown handler for one window: Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z while a calendar view is
 * the active tab, nothing in a text field has focus and no modal is open.
 * @param calendarActive - whether the active tab in a window shows a calendar view
 * @param mac - Cmd rather than Ctrl (Platform.isMacOS)
 * @returns the handler, which hands back the undo or redo it started (resolving once written), for a caller
 *   that waits on it; a DOM listener's return value is ignored
 */
export function historyKeys(history: CalendarHistory, calendarActive: (doc: Document) => boolean, mac: boolean): (event: KeyboardEvent) => Promise<void> | undefined {
	return (event) => {
		const which = historyKey(event, mac)
		if (!which || event.defaultPrevented || inTextField(event.target)) return
		const doc = (event.target as Node | null)?.ownerDocument ?? document
		if (doc.querySelector('.modal-container') || !calendarActive(doc)) return
		event.preventDefault()
		event.stopPropagation()
		// Held down, the key repeats: each press is one step, so the repeats are taken and dropped, rather than
		// unwinding the history at key-repeat speed.
		if (event.repeat) return
		return which === 'undo' ? history.undo() : history.redo()
	}
}

/** What `registerHistoryKeys` needs of the plugin: listeners it removes on unload, and the workspace. */
export type KeysHost = Pick<Plugin, 'registerDomEvent' | 'registerEvent'> & { app: { workspace: Pick<Workspace, 'onLayoutReady' | 'iterateAllLeaves' | 'on'> } }

/**
 * @description Listens for the history keys in every window, once each (a second listener in a window would take
 * two steps per press): the main one, those open already (pop-outs open when the plugin is turned on send no
 * `window-open`), and each one opened later. On each window's document, in the capture phase.
 * @param main - the main window's document
 * @param onKey - the handler (`historyKeys`)
 */
export function registerHistoryKeys(host: KeysHost, main: Document, onKey: (event: KeyboardEvent) => unknown): void {
	const listening = new WeakSet<Document>()
	const listen = (doc: Document) => {
		if (listening.has(doc)) return
		listening.add(doc)
		host.registerDomEvent(doc, 'keydown', onKey, { capture: true })
	}
	listen(main)
	const { workspace } = host.app
	workspace.onLayoutReady(() => workspace.iterateAllLeaves((leaf) => listen(leaf.getContainer().doc)))
	host.registerEvent(workspace.on('window-open', (_, win) => listen(win.document)))
}

/**
 * @description Wires the calendar's history keys, as the plugin runs them: the shared history, acting only while
 * a calendar view is the active tab (`calendarActive`), in every window (`registerHistoryKeys`).
 * @param main - the main window's document
 * @param mac - Cmd rather than Ctrl (Platform.isMacOS)
 */
export function registerCalendarHistory(host: KeysHost, main: Document, mac: boolean): void {
	registerHistoryKeys(host, main, historyKeys(calendarHistory, calendarActive, mac))
}
