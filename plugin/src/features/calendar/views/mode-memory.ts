/*
	──────────────────────────────
	   Which layout each tab shows
	──────────────────────────────
	A calendar opens on its view's "Opens on" layout; once a tab switches, that tab keeps its choice
	until it closes, across relaunches. Kept per vault in Obsidian's local storage, by the tab's leaf id
	(which `workspace.json` keeps across relaunches) and the calendar's place in it, so two calendars
	in one tab (a note embedding two bases) keep a layout each.

	→ Closed tabs are forgotten (`prune`) when the layout changes, so the store never grows past the
	  tabs that are open.
*/

import type { App } from 'obsidian'
import { type CalendarMode, modeOf } from '@oxidian/calendar'

/** The local-storage key the choices are kept under. */
const STORAGE_KEY = 'oxidian-calendar-modes'

/** The choices: leaf id → the calendar's place in that tab → its layout. */
export type ModeStore = Record<string, Record<string, CalendarMode>>

/**
 * @description Reads the saved choices, dropping anything that isn't one (a hand-edited or older value).
 * @param raw - what local storage holds
 */
export function readModes(raw: unknown): ModeStore {
	const store: ModeStore = {}
	if (!raw || typeof raw !== 'object') return store
	for (const [leaf, places] of Object.entries(raw)) {
		if (!places || typeof places !== 'object') continue
		for (const [place, value] of Object.entries(places)) {
			const mode = modeOf(value)
			if (mode) (store[leaf] ??= {})[place] = mode
		}
	}
	return store
}

/**
 * @description The choices without the tabs that are no longer open.
 * @param store - the saved choices
 * @param open - the leaf ids of every open tab
 */
export function prune(store: ModeStore, open: ReadonlySet<string>): ModeStore {
	return Object.fromEntries(Object.entries(store).filter(([leaf]) => open.has(leaf)))
}

/** Where a calendar is, as far as choosing its layout goes. */
export interface LayoutPlace {
	/** The tab and place it last chose for; null when it hasn't chosen yet. `''` is "not in a tab". */
	chosenFor: string | null
	/**
	 * The tab and place it is at now; `''` when it is in no tab (a hover preview), null while Bases hasn't
	 * given the view its config (then nothing is known, not even "Opens on").
	 */
	at: string | null
	/** The view's "Opens on" was just changed. */
	opensOnChanged: boolean
	/** The layout this tab was left on at this place; null when it hasn't switched (or isn't a tab). */
	remembered: CalendarMode | null
	/** The view's "Opens on". */
	opensOn: CalendarMode
}

/**
 * @description The layout a calendar should show now, or null to leave it as it is. It chooses at its
 * first known place, at a new place (another Calendar view of the base picked in the same tab), and when
 * "Opens on" changes: the tab's memory, else "Opens on". Outside a tab (a hover preview) only "Opens on".
 * → A renamed view, base or embedding note is a new place, so its tab goes back to "Opens on".
 * @returns the layout and the place it was chosen for
 */
export function layoutFor(place: LayoutPlace): { mode: CalendarMode; chosenFor: string } | null {
	const { chosenFor, at, opensOnChanged } = place
	if (at === null) return null
	if (at === chosenFor && !opensOnChanged) return null
	return { mode: (at && place.remembered) || place.opensOn, chosenFor: at }
}

/** Reads and writes the choices in the vault's local storage; see the section note. */
export class ModeMemory {
	readonly #app: App

	/** @param app - the app, for its local storage and workspace */
	constructor(app: App) {
		this.#app = app
	}

	/** The layout a calendar at `place` in tab `leaf` was left on; null when it hasn't switched. */
	get(leaf: string, place: string): CalendarMode | null {
		return readModes(this.#app.loadLocalStorage(STORAGE_KEY))[leaf]?.[place] ?? null
	}

	/** Remembers the layout a calendar at `place` in tab `leaf` is on now. */
	set(leaf: string, place: string, mode: CalendarMode): void {
		const store = readModes(this.#app.loadLocalStorage(STORAGE_KEY))
		;(store[leaf] ??= {})[place] = mode
		this.#app.saveLocalStorage(STORAGE_KEY, store)
	}

	/** Forgets the tabs that have closed. */
	forgetClosed(): void {
		const store = readModes(this.#app.loadLocalStorage(STORAGE_KEY))
		if (!Object.keys(store).length) return
		const open = new Set<string>()
		this.#app.workspace.iterateAllLeaves((leaf) => {
			const id = (leaf as unknown as { id?: unknown }).id
			if (typeof id === 'string') open.add(id)
		})
		const kept = prune(store, open)
		if (Object.keys(kept).length !== Object.keys(store).length) this.#app.saveLocalStorage(STORAGE_KEY, kept)
	}
}
