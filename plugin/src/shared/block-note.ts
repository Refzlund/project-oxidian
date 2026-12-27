/*
	──────────────────────────────
	   The note round a block
	──────────────────────────────
	A drawing or spreadsheet in the middle of a note is edited there and written back into the note: through the note's open
	editor, so the cursor and undo stay, or on disk where none is open.

	→ KEY: Obsidian closes a note by unloading what is drawn in it first; then it writes the editor's text, if anything in it
	  changed in the last two seconds, and only then does the editor go. So what a block still has goes into that editor, at
	  once: written to the file, it was written over by that last save, the block as it was before "Edit" with it, and
	  nobody was told.
	→ NOTE: any other time a block goes (drawn anew, the pane showing another note), the editor is just being changed or
	  has let the note go: then the file it is.
*/

import { MarkdownView, type App, type TFile } from 'obsidian'
import { changedRange } from '@oxidian/drawing/format'

/** The block isn't in its note any more, or not as it was, or its note is gone. */
export class BlockGone extends Error {}

/** How long after a save that failed as something went away it is tried once more (ms). */
export const againAfter = 2000

/**
 * The last save of what goes away: once more a little later where the file couldn't be written, as another program holds
 * it. Each save reads the note first, so it writes over nothing that came meanwhile.
 * @param save - given true as it goes, false later: what was closing then has closed
 * @throws what the second one threw, or `BlockGone` at once
 */
export async function savedAsItGoes<T>(save: (leaving: boolean) => Promise<T>): Promise<T> {
	try {
		return await save(true)
	} catch (error) {
		if (error instanceof BlockGone) throw error
	}
	await new Promise((resolve) => window.setTimeout(resolve, againAfter))
	return save(false)
}

/** The note a block is in, for reading and changing it. */
export class BlockNote {
	/** The pane the block is drawn in, once found. */
	#own: MarkdownView | null = null
	/** The note's file, once found: renamed or moved, it is the same one under another path. */
	#known: TFile | null = null

	/**
	 * @param path - the note's path in the vault
	 * @param block - the block's element
	 */
	constructor(
		private readonly app: App,
		private readonly path: string,
		private readonly block: HTMLElement
	) {}

	/** The note's file, wherever it is by now; null when it is gone from the vault. */
	get file(): TFile | null {
		this.#known ??= this.app.vault.getFileByPath(this.path)
		return this.#known && this.app.vault.getFileByPath(this.#known.path)
	}

	/** The note's name now, or the last it had. */
	get name(): string {
		return this.file?.basename ?? this.#known?.basename ?? this.path.split('/').pop()!.replace(/\.md$/, '')
	}

	/** The note's pane in Live Preview or source mode, if any: the block's own rather than another. */
	#open(): MarkdownView | null {
		const panes: MarkdownView[] = []
		const path = this.file?.path
		if (path === undefined) return null
		for (const { view } of this.app.workspace.getLeavesOfType('markdown')) {
			if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source') panes.push(view)
		}
		const own = panes.find((pane) => pane.containerEl.contains(this.block))
		if (own) this.#own = own
		return own ?? panes[0] ?? null
	}

	/**
	 * The block's pane, once Obsidian has begun to close it: its editor still stands, and is saved next. (Switched to
	 * Reading view, it isn't: what that shows is.)
	 */
	#closing(): MarkdownView | null {
		// (A note gone from the vault isn't saved as its pane closes.)
		const pane = this.file && this.#own
		// (`_loaded`: Obsidian's `Component`, false from the moment it begins to unload what it holds.)
		return pane && (pane as unknown as { _loaded?: boolean })._loaded === false && pane.getMode() === 'source' ? pane : null
	}

	/** The note's text now: its open editor's (it may not be saved yet), else the file's; null when it isn't in the vault. */
	async text(): Promise<string | null> {
		const pane = this.#open()
		if (pane) return pane.editor.getValue()
		const { file } = this
		return file ? this.app.vault.cachedRead(file) : null
	}

	/**
	 * Changes the note.
	 * @param transform - the note's text changed, or null where it can't be
	 * @param leaving - the block is going away (see the file notes)
	 * @returns whether it was changed
	 */
	async change(transform: (text: string) => string | null, leaving = false): Promise<boolean> {
		// (Nothing awaited before this: Obsidian saves in the same turn.)
		const pane = leaving ? this.#closing() : this.#open()
		if (pane) {
			const text = pane.editor.getValue()
			const next = transform(text)
			if (next === null) return false
			// Only what changed is replaced, so the editor keeps its cursor and undo history.
			const { from, to, insert } = changedRange(text, next)
			pane.editor.replaceRange(insert, pane.editor.offsetToPos(from), pane.editor.offsetToPos(to))
			return true
		}
		const { file } = this
		if (!file) return false
		let done = false
		await this.app.vault.process(file, (text) => {
			const next = transform(text)
			done = next !== null
			return next ?? text
		})
		return done
	}
}
