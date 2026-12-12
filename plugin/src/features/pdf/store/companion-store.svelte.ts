import type { App, EventRef, TAbstractFile, TFile } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import { companionPathFor, emptyCompanion, readCompanionNote, serializeCompanion, writeCompanionNote } from '../core/companion'
import { pdfVersionState } from '../core/remap'
import type { Annotation, Companion } from '../core/types'
import { matchRects, type PageTexts } from '../render/page-text'
import type { PdfFingerprint } from './fingerprint'
import { conflictCopyPath, outsideChange } from './outside'
import { placeAgain, problemsOf } from './refind'

/*
	──────────────────────────────
	   A PDF's companion note, live
	──────────────────────────────
	One store per open PDF, shared by every pane showing it: it reads `Paper.pdf.annotations.md`
	(`core/companion.ts`), holds the parsed companion as `$state` for whatever shows it (the view, the sidebar,
	tools), and writes changes back 1.5 s after the last one, merging changes made elsewhere in the meantime
	(as `drawings/view.ts` does for drawings: against the text last read from or written to disk).

	→ KEY: no note is made until there is something in it: opening a PDF never writes (design → A PDF without a
	  companion note). Once a note exists, writes go through `vault.process`, so the comments system's
	  `<!-- oxidian-comments -->` section and anything else in the note are kept as they are on disk.
	→ KEY: the local PDF is checked against the note's header (`pdfVersionState`): a PDF the note has moved on
	  from, or one not downloaded yet, shows the annotations read-only (`status: 'waiting'`); one no version
	  knows gets its quotes placed again (`refind.ts`), recorded, and written.
	→ GOTCHA: while a note exists (`exists`), a write never CREATES one at the companion path: a missing file
	  then means the pair is being moved (`pair.ts` renames the PDF, then its note), so the write waits. A
	  deleted note (the `delete` event) clears `exists`, and the next change makes it again.
*/

/** Saves wait this long after the last change (ms), as drawing embeds do. */
export const saveDelay = 1500

/**
 * What the store is doing: reading the note and checking the PDF (`loading`), editable (`ready`), or showing
 * the annotations read-only until the PDF they belong to is here (`waiting`).
 */
export type CompanionStatus = 'loading' | 'ready' | 'waiting'

/** What a store needs from a view showing the PDF. */
export interface CompanionSource {
	/** The local PDF's fingerprint; null when only a placeholder of it is here. */
	fingerprint(): Promise<PdfFingerprint | null>
	/** The PDF's page count. */
	pageCount(): number
	/** The PDF's page texts (for placing quotes again, and for tools quoting text); null while it isn't open. */
	texts(): PageTexts | null
	/** Tells the person something about the annotations (a notice); one source of a shared store is asked. */
	say(message: string): void
}

/** Hears every change of the companion: `origin` is what the change was made with (`change`'s), null from disk. */
export type CompanionListener = (companion: Companion, origin: unknown) => void

/** The stores open now, by PDF (a `TFile` keeps its identity through renames). */
const open = new Map<TFile, CompanionStore>()

/** Whether a companion holds nothing worth a note: no annotations, placed or not, and no lines kept for later. */
const isEmpty = (companion: Companion) => !companion.annotations.length && !companion.unplaced?.length && !companion.broken.length

/** Whether two companions write the same block. */
const same = (a: Companion, b: Companion) => a === b || serializeCompanion(a) === serializeCompanion(b)

export class CompanionStore {
	/** The companion: header, placed annotations, *Couldn't place*, kept lines. Replaced, never mutated. */
	companion: Companion = $state.raw(emptyCompanion())
	status: CompanionStatus = $state('loading')
	/** The note exists on disk. */
	exists = $state(false)
	/** Why the last write failed (shown by the view); null when it didn't. */
	error: string | null = $state(null)
	/** *Couldn't place* and *Check this*, for the Notes tab. */
	problems = $derived(problemsOf(this.companion))
	/** Resolves once the note has been read and the PDF checked. */
	readonly ready: Promise<void>

	#sources = new Set<CompanionSource>()
	#listeners = new Set<CompanionListener>()
	#events: EventRef[] = []
	/** The note's text as last read from or written to disk: the base for merging changes made elsewhere. */
	#onDisk = ''
	/** The text this store last wrote, so its own write isn't taken for a change made elsewhere. */
	#lastWritten: string | null = null
	/** Changes not yet written. */
	#pending = false
	#timer: ReturnType<typeof setTimeout> | null = null
	#queue: Promise<void> = Promise.resolve()
	/** The local PDF's SHA-256 once worked out (to pick a side of a conflict); null before, or for a placeholder. */
	#sha: string | null = null
	#closed = false

	private constructor(
		private app: App,
		/** The PDF; its `path` follows renames. */
		readonly pdf: TFile
	) {
		const vault = app.vault
		this.#events.push(
			vault.on('modify', (file) => this.#diskChanged(file)),
			vault.on('create', (file) => this.#diskChanged(file)),
			vault.on('delete', (file) => this.#deleted(file.path)),
			vault.on('rename', (file, old) => {
				if (file.path === this.path) this.#diskChanged(file)
				else if (old === this.path) this.#deleted(old)
			})
		)
		this.ready = this.#load()
	}

	/**
	 * The store of a PDF, opened (or shared, when another pane has it open) for a view.
	 * @param source - what this view knows about the PDF; give the same object to `close`
	 */
	static open(app: App, pdf: TFile, source: CompanionSource): CompanionStore {
		let store = open.get(pdf)
		if (!store) {
			store = new CompanionStore(app, pdf)
			open.set(pdf, store)
		}
		store.#sources.add(source)
		return store
	}

	/** The companion note's path now (it follows the PDF). */
	get path(): string {
		return companionPathFor(this.pdf.path)
	}

	/** Changes are refused: the annotations wait for their PDF, or are still being read. */
	get readOnly(): boolean {
		return this.status !== 'ready'
	}

	/** The PDF's page texts, from a pane showing it; null when none can read them. */
	get texts(): PageTexts | null {
		for (const source of this.#sources) {
			const texts = source.texts()
			if (texts) return texts
		}
		return null
	}

	/** A view lets go: unsaved changes are written, and the last one to go closes the store. */
	async close(source: CompanionSource): Promise<void> {
		this.#sources.delete(source)
		await this.flush()
		if (this.#sources.size || this.#closed) return
		this.#closed = true
		if (open.get(this.pdf) === this) open.delete(this.pdf)
		for (const ref of this.#events) this.app.vault.offref(ref)
		this.#events = []
		this.#listeners.clear()
	}

	/** Hears every change (see `CompanionListener`); returns a function that stops it. */
	subscribe(listener: CompanionListener): () => void {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	/**
	 * Changes the companion and saves it 1.5 s after the last change.
	 * @param edit - returns the new companion from the current one (never mutate it)
	 * @param origin - handed to listeners, so the one making the change can tell its own change apart
	 * @returns false when changes are refused (`readOnly`)
	 */
	change(edit: (companion: Companion) => Companion, origin: unknown = null): boolean {
		if (this.readOnly || this.#closed) return false
		const next = edit(this.companion)
		if (next === this.companion) return true
		this.#pending = true
		this.#set(next, origin)
		this.#schedule()
		return true
	}

	/** Adds an annotation (placed, after the others). */
	add(annotation: Annotation, origin: unknown = null): boolean {
		return this.change((c) => ({ ...c, annotations: [...c.annotations, annotation] }), origin)
	}

	/** Changes an annotation's fields (placed or not); nothing when no annotation has that id. */
	update(id: string, patch: Partial<Annotation>, origin: unknown = null): boolean {
		const edit = (list: readonly Annotation[]) => list.map((a) => (a.id === id ? ({ ...a, ...patch, id } as Annotation) : a))
		return this.change((c) => ({ ...c, annotations: edit(c.annotations), unplaced: edit(c.unplaced ?? []) }), origin)
	}

	/** Removes an annotation, placed or not. */
	remove(id: string, origin: unknown = null): boolean {
		return this.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== id), unplaced: (c.unplaced ?? []).filter((a) => a.id !== id) }), origin)
	}

	/** Writes unsaved changes now (a pane closing, the plugin unloading). */
	flush(): Promise<void> {
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = null
		this.#queue = this.#queue.then(() => this.#write()).catch((error: unknown) => {
			// Kept unsaved: the next change, or the next flush, tries again.
			this.error = error instanceof Error ? error.message : String(error)
			console.error(`[Oxidian] PDFs: ${this.path} could not be saved`, error)
		})
		return this.#queue
	}

	/** The PDF file changed (a new version arrived, or a page tool wrote it): check it against the note again. */
	pdfChanged(): Promise<void> {
		return this.#checkVersion()
	}

	/* ── Reading ─────────────────────────────────────────────────────────── */

	async #load(): Promise<void> {
		const file = this.app.vault.getFileByPath(this.path)
		if (file) {
			const text = await this.app.vault.read(file)
			this.#onDisk = text
			this.exists = true
			this.#set(readCompanionNote(text).companion, null)
		}
		await this.#checkVersion()
	}

	/** Compares the local PDF with the note's header, and acts on it (see the file's notes). */
	async #checkVersion(): Promise<void> {
		const header = this.companion.header
		// Nothing recorded to compare with: no hashing needed until the first save.
		if (!header.sha256) {
			this.status = 'ready'
			return
		}
		const local = await this.#fingerprint()
		this.#sha = local?.sha256 ?? null
		const state = pdfVersionState(this.companion.header, this.#sha)
		if (state === 'behind' || state === 'waiting') {
			this.status = 'waiting'
			return
		}
		if (state === 'changed' && local) await this.#placeAgain(local)
		this.status = 'ready'
	}

	/** The PDF itself changed: every quote searched for again, the change recorded and written. */
	async #placeAgain(local: PdfFingerprint): Promise<void> {
		const texts = this.texts
		if (!texts) return
		const [prepared, pages] = await Promise.all([texts.all(), texts.pages()])
		const next = placeAgain(this.companion, prepared, { id: newId(), sha256: local.sha256, size: local.size, count: texts.count }, (match) => {
			const page = pages[match.page - 1]
			return page ? matchRects(page, match.start, match.end) : undefined
		})
		this.#pending = true
		this.#set(next, null)
		const { couldntPlace, checkThis } = problemsOf(next)
		if (couldntPlace.length || checkThis.length) this.#say(`This PDF changed. Annotations were placed again: ${checkThis.length} to check, ${couldntPlace.length} couldn’t be placed (see the Notes tab).`)
		await this.flush()
	}

	async #fingerprint(): Promise<PdfFingerprint | null> {
		for (const source of this.#sources) return source.fingerprint()
		return null
	}

	#say(message: string): void {
		for (const source of this.#sources) return source.say(message)
	}

	/* ── Changes on disk ─────────────────────────────────────────────────── */

	#diskChanged(file: TAbstractFile): void {
		if (file.path !== this.path || this.#closed) return
		void this.ready.then(async () => {
			const text = await this.app.vault.read(file as TFile)
			if (text === this.#onDisk || text === this.#lastWritten) return
			this.#take(text)
		})
	}

	/** Takes the note's text as changed elsewhere: shown as is, or merged with unsaved changes here. */
	#take(text: string): void {
		const before = this.companion.header
		const result = outsideChange(readCompanionNote(this.#onDisk).companion, this.companion, readCompanionNote(text).companion, this.#pending, this.#sha)
		this.#onDisk = text
		this.exists = true
		this.#pending = result.write
		if (result.conflictCopy) void this.#writeConflictCopy(result.conflictCopy)
		if (!same(result.companion, this.companion)) this.#set(result.companion, null)
		if (result.write) this.#schedule()
		// Another device recorded a new PDF (a page tool, or a replacement): is this one behind now?
		if (result.companion.header.sha256 !== before.sha256) void this.#checkVersion()
	}

	#deleted(path: string): void {
		if (path !== this.path || this.#closed) return
		this.exists = false
		this.#onDisk = ''
		this.#lastWritten = null
		// Unsaved changes make a new note; without any, the annotations went with the note.
		if (!this.#pending) this.#set(emptyCompanion(), null)
	}

	/* ── Writing ─────────────────────────────────────────────────────────── */

	#schedule(): void {
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = setTimeout(() => {
			this.#timer = null
			void this.flush()
		}, saveDelay)
	}

	async #write(): Promise<void> {
		if (!this.#pending) return
		await this.#stamp()
		const companion = this.companion
		const linkpath = this.app.metadataCache.fileToLinktext(this.pdf, this.path, false)
		const file = this.app.vault.getFileByPath(this.path)
		let written: string
		if (!file) {
			if (this.exists) {
				// Being moved with its PDF: try again once it's there.
				this.#schedule()
				return
			}
			if (isEmpty(companion)) {
				this.#pending = false
				return
			}
			written = writeCompanionNote(null, companion, linkpath)
			this.#lastWritten = written
			await this.app.vault.create(this.path, written)
		} else {
			let merged = companion
			written = await this.app.vault.process(file, (current) => {
				// Changed elsewhere since it was last read, and that change hasn't reached this store yet: merged now.
				if (current !== this.#onDisk && current !== this.#lastWritten) merged = outsideChange(readCompanionNote(this.#onDisk).companion, companion, readCompanionNote(current).companion, true, this.#sha).companion
				const text = writeCompanionNote(current, merged, linkpath)
				this.#lastWritten = text
				return text
			})
			this.#onDisk = written
			// What was written is shown, with any change made while it was being written merged onto it.
			if (merged !== companion) this.#set(this.companion === companion ? merged : outsideChange(companion, this.companion, merged, true, this.#sha).companion, null)
		}
		this.#onDisk = written
		this.exists = true
		this.error = null
		// Changes made while the write was under way are still unsaved (and have their own save coming).
		this.#pending = this.companion !== companion && !same(this.companion, readCompanionNote(written).companion)
	}

	/** The header records the PDF the annotations are placed against, on the first save. */
	async #stamp(): Promise<void> {
		if (this.companion.header.sha256) return
		const local = await this.#fingerprint()
		if (!local) return
		this.#sha = local.sha256
		const pages = this.#sources.values().next().value?.pageCount()
		const current = this.companion
		this.companion = { ...current, header: { ...current.header, sha256: local.sha256, size: local.size, ...(pages ? { pages } : {}) } }
	}

	async #writeConflictCopy(copy: Companion): Promise<void> {
		const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')
		const path = conflictCopyPath(this.path, stamp)
		try {
			const linkpath = this.app.metadataCache.fileToLinktext(this.pdf, path, false)
			if (!this.app.vault.getFileByPath(path)) await this.app.vault.create(path, writeCompanionNote(null, copy, linkpath))
			this.#say(`Pages of ${this.pdf.name} were reorganised on two devices at once. The other version of its annotations is in “${path.split('/').pop()}”.`)
		} catch (error) {
			console.error(`[Oxidian] PDFs: the conflict copy ${path} could not be written`, error)
		}
	}

	/** Replaces the companion and tells every listener. */
	#set(companion: Companion, origin: unknown): void {
		this.companion = companion
		for (const listener of this.#listeners) listener(companion, origin)
	}
}
