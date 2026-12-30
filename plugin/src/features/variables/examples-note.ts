/*
	──────────────────────────────
	     Open maths examples
	──────────────────────────────
	The command "Open maths examples": a note showing what maths can do, every line live
	(`examples-content.ts`). The first time, it asks where to write the note (the vault's root, as
	`Maths examples.md`, unless the user says otherwise), and remembers the place; after that it opens it.

	→ KEY: it never overwrites a note. A note already at the chosen place is opened as it is.
	→ NOTE: the place is remembered in the plugin's data (`math.examplesNote`), not shown in settings. A
	  note moved or deleted since is asked for again, as the first time.
*/

import { Modal, normalizePath, Notice, Setting, type App, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { mathsExamples } from './examples-content'
import { holdsWhileOpen } from '../../shared/held-work'

/** Where the note goes unless the user says otherwise. */
export const defaultExamplesPath = 'Maths examples.md'

/**
 * @description The vault path a typed place means: trimmed, `/` for `\`, no leading `/`, and `.md` added
 * when missing. Null for a place that names no note (empty, or a folder ending in `/`).
 * @example examplesPath(' Maths/Examples ') // 'Maths/Examples.md'
 */
export function examplesPath(typed: string): string | null {
	const path = typed.trim().replace(/\\/g, '/').replace(/^\/+/, '')
	if (path === '' || path.endsWith('/')) return null
	const named = /\.md$/i.test(path) ? path : `${path}.md`
	if (named.replace(/\.md$/i, '').split('/').pop() === '') return null
	return normalizePath(named)
}

/**
 * @description Adds the command "Open maths examples". Side effect: registers the command; it is offered
 * while inline maths is on.
 */
export function registerExamplesNote(plugin: OxidianPlugin) {
	plugin.addCommand({
		id: 'open-maths-examples',
		name: 'Open maths examples',
		icon: 'lucide-book-open',
		checkCallback: (checking) => {
			if (!plugin.settings.data.math.enabled) return false
			if (!checking) {
				openExamples(plugin).catch((error: unknown) => {
					console.error('Project Oxidian: could not open the maths examples', error)
					new Notice(`Couldn't open the maths examples: ${error instanceof Error ? error.message : String(error)}`)
				})
			}
			return true
		}
	})
}

/**
 * @description Opens the examples note, writing it first where the user says when it isn't there yet.
 * Side effects: may create the note (and its folder), remember its place, and opens it in the current tab.
 * @throws when the vault can't write the note
 */
async function openExamples(plugin: OxidianPlugin) {
	const { app } = plugin
	const remembered = plugin.settings.data.math.examplesNote
	const existing = remembered ? app.vault.getFileByPath(remembered) : null
	if (existing) return app.workspace.getLeaf(false).openFile(existing)

	const path = await askForPlace(app)
	if (path === null) return
	const file = app.vault.getFileByPath(path) ?? (await writeExamples(app, path))
	if (plugin.settings.data.math.examplesNote !== path) {
		plugin.settings.data.math.examplesNote = path
		plugin.settings.changed()
	}
	await app.workspace.getLeaf(false).openFile(file)
}

/**
 * @description Writes the examples note at `path`, making its folder when missing.
 * @throws when the vault can't (a file where the folder would go)
 */
async function writeExamples(app: App, path: string): Promise<TFile> {
	const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
	if (folder && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder)
	return app.vault.create(path, mathsExamples)
}

/** Asks where to write the note; its vault path, or null when dismissed. */
function askForPlace(app: App): Promise<string | null> {
	return new Promise((resolve) => new PlaceModal(app, resolve).open())
}

/** "Where should the maths examples go?", with the vault's root as `Maths examples.md` filled in. */
class PlaceModal extends Modal {
	#typed = defaultExamplesPath
	#answered = false

	constructor(
		app: App,
		private readonly answer: (path: string | null) => void
	) {
		super(app)
	}

	/** The place's field, filled in, and the button that writes the note. */
	onOpen(): void {
		holdsWhileOpen(this, 'a place for the examples being chosen')
		this.setTitle('Where should the maths examples go?')
		this.contentEl.createEl('p', { text: 'A note of examples is written there, and opened from there from now on. A note already there is opened as it is.' })
		new Setting(this.contentEl).setName('Note').addText((text) => {
			text.setValue(this.#typed).onChange((value) => (this.#typed = value))
			text.inputEl.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' && !event.isComposing) {
					event.preventDefault()
					// (A held one doesn't answer: it may still be the Enter that chose the command.)
					if (!event.repeat) this.#submit()
				}
			})
			window.setTimeout(() => text.inputEl.select())
		})
		new Setting(this.contentEl).addButton((button) => button.setButtonText('Write and open').setCta().onClick(() => this.#submit()))
	}

	/** Answers with the typed place, unless it names no note. */
	#submit() {
		const path = examplesPath(this.#typed)
		if (path === null) {
			new Notice('Type the name of a note, such as Maths examples.md')
			return
		}
		this.#answered = true
		this.answer(path)
		this.close()
	}

	/** Closed without writing: dismissed. */
	onClose(): void {
		if (!this.#answered) this.answer(null)
		this.contentEl.empty()
	}
}
