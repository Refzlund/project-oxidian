/*
	──────────────────────────────
	   This device's formula bar
	──────────────────────────────
	Whether the formula bar shows above the grid: one choice per device, for every spreadsheet, kept in
	Obsidian's local storage (this vault, this device), so it never syncs.

	→ KEY: per device, not per sheet as the gridlines and headings are (`SheetData.gridlines`). Those change what
	  the spreadsheet LOOKS like, so they travel with the file as Excel keeps them in the workbook; the formula bar
	  is how this person edits, so it follows the person, as Excel keeps it among the application's own options.
	  Kept in the file, hiding it on a phone for room would take it away from everyone on the note.
	→ NOTE: one choice for all spreadsheets (not one per note, as `view-store.ts` keeps the scroll position):
	  someone who hides it wants it gone in the next spreadsheet too, and every open spreadsheet follows at once.
*/

/** Obsidian's local storage of this vault on this device: the part of `App` the choice is kept with. */
export interface LocalStore {
	loadLocalStorage(key: string): unknown
	/** `null` removes the key. */
	saveLocalStorage(key: string, value: unknown): void
}

const key = 'oxidian-sheet-formula-bar'

/** Whether this device shows the formula bar; reactive, so every spreadsheet open follows a change at once. */
export class FormulaBarChoice {
	#shown = $state(true)
	readonly #store: LocalStore

	/** @param store - where the choice is read from now and written to on each change */
	constructor(store: LocalStore) {
		this.#store = store
		this.#shown = store.loadLocalStorage(key) !== false
	}

	/** The formula bar shows. */
	get shown(): boolean {
		return this.#shown
	}

	/**
	 * Shows or hides the formula bar, remembering it on this device.
	 * @sideeffect writes local storage: `false` while hidden, nothing while shown (the default)
	 */
	set(shown: boolean) {
		this.#shown = shown
		this.#store.saveLocalStorage(key, shown ? null : false)
	}

	/** Hides a shown formula bar, shows a hidden one. */
	toggle() {
		this.set(!this.#shown)
	}
}

/** One choice per store (per `App`), so every view of the vault reads the same one. */
const choices = new WeakMap<LocalStore, FormulaBarChoice>()

/** This device's formula bar choice for a vault, read from its local storage the first time it is asked for. */
export function formulaBarOf(store: LocalStore): FormulaBarChoice {
	let choice = choices.get(store)
	if (!choice) choices.set(store, (choice = new FormulaBarChoice(store)))
	return choice
}
