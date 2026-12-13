import type { App, EventRef, TAbstractFile, TFile } from 'obsidian'
import { inFolder, snippetOf, sortSnippets, type Snippet } from './model'

/*
	──────────────────────────────
	    The snippets folder, live
	──────────────────────────────
	Every snippet in the snippets folder (`model.ts`), as `$state` for the palette, kept up to date as notes
	there are made, changed, renamed and deleted, and when the folder setting changes. One store serves every
	PDF view.

	→ NOTE: a note is read again when it changes; the folder is read whole only on load and when it's moved.
*/

export class SnippetStore {
	/** The snippets, in the palette's order. Replaced, never mutated. */
	snippets: readonly Snippet[] = $state.raw([])
	/** Whether the folder has been read once. */
	loaded = $state(false)

	#byPath = new Map<string, Snippet>()
	#events: EventRef[] = []
	/** Counts reads of the whole folder, so an older one that finishes late is dropped. */
	#loads = 0
	/** The latest read of the whole folder; null before the first (changes are ignored until then). */
	#loading: Promise<void> | null = null

	/**
	 * @param folder - the snippets folder setting now (read on every event: a changed setting takes effect at once)
	 */
	constructor(
		private app: App,
		private folder: () => string
	) {
		const { vault } = app
		this.#events.push(
			vault.on('create', (file) => this.#changed(file)),
			vault.on('modify', (file) => this.#changed(file)),
			vault.on('delete', (file) => this.#gone(file.path)),
			vault.on('rename', (file, old) => {
				this.#gone(old)
				this.#changed(file)
			})
		)
	}

	/**
	 * Reads the whole folder: first once the vault is ready (Obsidian announces every file as created while
	 * it starts, and those are ignored until then), again after the setting changed.
	 */
	load(): Promise<void> {
		this.#loading = this.#load()
		return this.#loading
	}

	async #load(): Promise<void> {
		const load = ++this.#loads
		const folder = this.folder()
		const files = this.app.vault.getMarkdownFiles().filter((file) => inFolder(file.path, folder))
		const read = await Promise.all(files.map((file) => this.#read(file)))
		if (load !== this.#loads) return
		this.#byPath = new Map(read.filter((s): s is Snippet => !!s).map((s) => [s.path, s]))
		this.#publish()
		this.loaded = true
	}

	/** The snippet a note is, by path. */
	get(path: string): Snippet | undefined {
		return this.#byPath.get(path)
	}

	/** Stops following the vault. */
	dispose(): void {
		for (const ref of this.#events) this.app.vault.offref(ref)
		this.#events = []
	}

	async #read(file: TFile): Promise<Snippet | null> {
		try {
			// (The flag is read from the text: the metadata cache may not have caught up with a note just made.)
			return snippetOf(file.path, await this.app.vault.cachedRead(file))
		} catch (error) {
			// One unreadable note leaves the others in the palette.
			console.error(`[Oxidian] PDF snippets: ${file.path} could not be read`, error)
			return null
		}
	}

	#changed(file: TAbstractFile): void {
		const path = file.path
		if (!this.#loading || !inFolder(path, this.folder()) || !('extension' in file)) return
		// (After the folder's read: one under way would replace what this one finds.)
		void this.#loading.then(() => this.#read(file as TFile)).then((snippet) => {
			// Renamed, deleted or no longer in the folder while being read: its own event (or load) has it.
			const still = file.path === path && this.app.vault.getAbstractFileByPath(path) === file && inFolder(path, this.folder())
			if (!still) return
			if (snippet) this.#byPath.set(path, snippet)
			else this.#byPath.delete(path)
			this.#publish()
		})
	}

	#gone(path: string): void {
		if (this.#byPath.delete(path)) this.#publish()
	}

	#publish(): void {
		this.snippets = sortSnippets([...this.#byPath.values()])
	}
}
