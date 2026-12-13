import type { App, EventRef, TAbstractFile, TFile } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import { companionPathFor, emptyCompanion, pdfPathForCompanion, readCompanionNote, serializeCompanion, writeCompanionNote } from '../core/companion'
import { isEmptyCompanion, joinCompanion, keepsSplit, layoutCompanion, mainPart, partOfPath, partPath, sameNote, type PartKey } from '../core/companion-parts'
import { pdfVersionState } from '../core/remap'
import type { Annotation, Companion, UserRect } from '../core/types'
import type { QuoteMatch } from '../core/anchor'
import type { PreparedPages } from '../core/normalize'
import { matchRects, type PageTexts } from '../render/page-text'
import { companionFiles } from './companion-files'
import { moveToTrash } from './vault-trash'
import type { PdfFingerprint } from './fingerprint'
import { conflictCopyPath, outsideChange, type OutsideChange } from './outside'
import { confirmPlaced, placeAgain, placeOneAgain, problemsOf, type PlaceAgainOutcome } from './refind'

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
	→ KEY: the store keeps the note's `TFile`, not its path: when the pair moves (`pair.ts` renames the PDF, then
	  its note) or the note's move fails (its new name is taken), writes keep going to the note it read, never
	  to whatever note sits at the PDF's companion path. A note renamed away from a companion's name, or
	  deleted, has left: its annotations go from the view (unless unsaved here), the header stays (so new
	  annotations keep the page numbering), and the next change makes a new note.
	→ KEY: a save that fails (a file locked by a sync client or a virus scanner) is tried again, waiting longer
	  each time, until it succeeds or the store closes; `error` says why meanwhile, and the person is told once.
	→ GOTCHA: changes on disk are merged in two places with ONE rule (`#takeOutside`): when the note's change
	  event arrives, and inside a write that finds the note changed before its event did (the only way in while
	  the store is still loading). Both keep the conflict copy and the side chosen.
	→ KEY: a note too big for one is kept in parts by page range (`core/companion-parts.ts`). The store holds ONE
	  companion and keeps what it knows of each note on disk apart (`#notes`); a change in any note is merged
	  as the whole companion, and a save writes only the notes whose annotations changed. A part left empty
	  goes to the trash, unless it changed elsewhere first (its change is merged, and the next save empties it).
*/

/** The longest wait between attempts at a save that keeps failing (ms). */
const maxRetryDelay = 60_000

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

/**
 * The page of an annotation in a PDF's companion, when a store has the note open now (a view of the PDF, or an
 * embed of it edited in place); null otherwise. Reads nothing: for what an unaliased `#id=` link reads
 * (`link-labels/label.ts`).
 */
export function openAnnotationPage(pdf: TFile, id: string): number | null {
	return open.get(pdf)?.companion.annotations.find((a) => a.id === id && !a.unplaced)?.page ?? null
}

/** One of the PDF's notes as this store knows it on disk. */
interface KnownNote {
	/** Its file; the path follows renames. */
	file: TFile
	/** Its text as last read from or written to disk: the base for merging changes made elsewhere. */
	text: string
	/** The text this store last wrote to it, so its own write isn't taken for a change made elsewhere. */
	lastWritten: string | null
	/** What it holds as of `text` (the objects written, so an unchanged note is told apart without writing it). */
	companion: Companion
}

/** Whether two companions write the same block. */
const same = (a: Companion, b: Companion) => a === b || serializeCompanion(a) === serializeCompanion(b)

export class CompanionStore {
	/** The companion: header, placed annotations, *Couldn't place*, kept lines. Replaced, never mutated. */
	companion: Companion = $state.raw(emptyCompanion())
	status: CompanionStatus = $state('loading')
	/** The note exists on disk. */
	exists = $state(false)
	/** Why saving fails (it's being tried again); null while saves succeed. */
	error: string | null = $state(null)
	/** *Couldn't place* and *Check this*, for the Notes tab. */
	problems = $derived(problemsOf(this.companion))
	/** Resolves once the note has been read and the PDF checked. */
	readonly ready: Promise<void>

	#sources = new Set<CompanionSource>()
	#listeners = new Set<CompanionListener>()
	#events: EventRef[] = []
	/** The PDF's notes as last read or written, by part (`mainPart` for the note itself); none before it has one. */
	#notes = new Map<PartKey, KnownNote>()
	/** Changes not yet written. */
	#pending = false
	#timer: ReturnType<typeof setTimeout> | null = null
	#queue: Promise<void> = Promise.resolve()
	/** The local PDF's SHA-256 once worked out (to pick a side of a conflict); null before, or for a placeholder. */
	#sha: string | null = null
	#closed = false
	/** Saves that failed in a row (the next waits longer). */
	#failures = 0

	private constructor(
		private app: App,
		/** The PDF; its `path` follows renames. */
		readonly pdf: TFile
	) {
		const vault = app.vault
		this.#events.push(
			vault.on('modify', (file) => this.#diskChanged(file)),
			vault.on('create', (file) => this.#diskChanged(file)),
			vault.on('delete', (file) => {
				const key = this.#keyOfFile(file)
				if (key !== null) this.#left(key)
			}),
			vault.on('rename', (file) => {
				// Still a companion's name: the pair is moving (the PDF follows). Any other name: it left its PDF.
				const key = this.#keyOfFile(file)
				if (key !== null) {
					if (!pdfPathForCompanion(file.path)) this.#left(key)
				} else this.#diskChanged(file)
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

	/** The companion note's path now: the note's own, else where the PDF's note goes (it follows the PDF). */
	get path(): string {
		return this.#notes.get(mainPart)?.file.path ?? companionPathFor(this.pdf.path)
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
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = null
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

	/**
	 * Searches one annotation's quote again in the PDF as it is now and places it where it is found (the Notes
	 * tab's *Search for its quote again*, `placeOneAgain`): exactly, off both lists; approximately, under
	 * *Check this*; not at all, left as it was.
	 * @returns the outcome; `refused` when changes are refused (`readOnly`) or no pane can read the PDF's text
	 */
	async placeOneAgain(id: string): Promise<PlaceAgainOutcome | 'refused'> {
		const texts = this.texts
		if (this.readOnly || this.#closed || !texts) return 'refused'
		const { prepared, quadsOf } = await this.#searchable(texts)
		let outcome: PlaceAgainOutcome = 'no-quote'
		// (Worked out from the companion as it is when the change lands, not as it was before the texts were read.)
		const changed = this.change((c) => {
			const result = placeOneAgain(c, id, prepared, quadsOf)
			outcome = result.outcome
			return result.companion
		})
		return changed ? outcome : 'refused'
	}

	/** Confirms a *Check this* annotation where it is (*It's right*): its flag goes. False when changes are refused. */
	confirmPlaced(id: string): boolean {
		return this.change((c) => confirmPlaced(c, id))
	}

	/** Writes unsaved changes now (a pane closing, the plugin unloading); a failure is tried again later. */
	flush(): Promise<void> {
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = null
		this.#queue = this.#queue.then(() => this.#write()).then(
			() => {
				this.#failures = 0
				this.error = null
			},
			(error: unknown) => this.#failed(error)
		)
		return this.#queue
	}

	/** A save failed: kept unsaved, said once, and tried again, waiting longer each time, while the store is open. */
	#failed(error: unknown): void {
		const message = error instanceof Error ? error.message : String(error)
		this.#failures++
		this.error = message
		console.error(`[Oxidian] PDFs: ${this.path} could not be saved (attempt ${this.#failures})`, error)
		if (this.#failures === 1) this.#say(`The annotations of “${this.pdf.name}” couldn’t be saved: ${message}. Trying again.`)
		if (this.#closed) return
		this.#timer = setTimeout(
			() => {
				this.#timer = null
				void this.flush()
			},
			Math.min(maxRetryDelay, saveDelay * 2 ** (this.#failures - 1))
		)
	}

	/** The PDF file changed (a new version arrived, or a page tool wrote it): check it against the note again. */
	pdfChanged(): Promise<void> {
		return this.#checkVersion()
	}

	/* ── Reading ─────────────────────────────────────────────────────────── */

	async #load(): Promise<void> {
		const files = companionFiles(this.app.vault, this.pdf.path)
		for (const [key, file] of files) {
			const text = await this.app.vault.read(file)
			this.#notes.set(key, { file, text, lastWritten: null, companion: readCompanionNote(text).companion })
		}
		if (files.size) {
			this.exists = this.#notes.has(mainPart)
			this.#set(this.#base(), null)
		}
		await this.#checkVersion()
	}

	/** The companion the notes on disk hold together, as last read or written (empty with no note). */
	#base(): Companion {
		return this.#notes.size ? joinCompanion(new Map([...this.#notes].map(([key, note]) => [key, note.companion]))) : emptyCompanion()
	}

	/** The notes on disk together, with one of them as `companion` instead: what the disk holds after a change there. */
	#withNote(key: PartKey, companion: Companion): Companion {
		const notes = new Map([...this.#notes].map(([k, note]) => [k, note.companion]))
		notes.set(key, companion)
		return joinCompanion(notes)
	}

	/** Whether the notes are in parts now. */
	#isSplit(): boolean {
		for (const key of this.#notes.keys()) if (key !== mainPart) return true
		return false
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
		const { prepared, quadsOf } = await this.#searchable(texts)
		const next = placeAgain(this.companion, prepared, { id: newId(), sha256: local.sha256, size: local.size, count: texts.count }, quadsOf)
		this.#pending = true
		this.#set(next, null)
		const { couldntPlace, checkThis } = problemsOf(next)
		if (couldntPlace.length || checkThis.length) this.#say(`This PDF changed. Annotations were placed again: ${checkThis.length} to check, ${couldntPlace.length} couldn’t be placed (see the Notes tab).`)
		await this.flush()
	}

	/** The PDF's page texts ready for finding quotes in, and a found quote's rectangles from its page's text runs. */
	async #searchable(texts: PageTexts): Promise<{ prepared: PreparedPages; quadsOf: (match: QuoteMatch) => UserRect[] | undefined }> {
		const [prepared, pages] = await Promise.all([texts.all(), texts.pages()])
		const quadsOf = (match: QuoteMatch) => {
			const page = pages[match.page - 1]
			return page ? matchRects(page, match.start, match.end) : undefined
		}
		return { prepared, quadsOf }
	}

	async #fingerprint(): Promise<PdfFingerprint | null> {
		for (const source of this.#sources) return source.fingerprint()
		return null
	}

	#say(message: string): void {
		for (const source of this.#sources) return source.say(message)
	}

	/* ── Changes on disk ─────────────────────────────────────────────────── */

	/** Which of the PDF's notes this file is, by the file read or written; null for any other file. */
	#keyOfFile(file: TAbstractFile): PartKey | null {
		for (const [key, note] of this.#notes) if (note.file === file) return key
		return null
	}

	/** Which note a file is: one read or written, or one appearing at a note's path where the store knows none. */
	#keyOf(file: TAbstractFile): PartKey | null {
		const known = this.#keyOfFile(file)
		if (known !== null) return known
		const key = partOfPath(this.pdf.path, file.path)
		return key !== null && !this.#notes.has(key) ? key : null
	}

	#diskChanged(file: TAbstractFile): void {
		if (this.#keyOf(file) === null || this.#closed) return
		void this.ready.then(async () => {
			const key = this.#keyOf(file)
			if (key === null) return
			const text = await this.app.vault.read(file as TFile)
			const known = this.#notes.get(key)
			if (text === (known?.text ?? '') || text === known?.lastWritten) {
				if (!known) this.#notes.set(key, { file: file as TFile, text, lastWritten: null, companion: readCompanionNote(text).companion })
				return
			}
			// (With unsaved changes, two renumberings may meet: the side kept is the one whose PDF this is.)
			if (this.#pending) this.#sha ??= (await this.#fingerprint())?.sha256 ?? null
			this.#take(key, file as TFile, text)
		})
	}

	/** Takes a note's text as changed elsewhere: shown as is, or merged with unsaved changes here. */
	#take(key: PartKey, file: TFile, text: string): void {
		const before = this.companion.header
		const theirs = readCompanionNote(text).companion
		const result = outsideChange(this.#base(), this.companion, this.#withNote(key, theirs), this.#pending, this.#sha)
		this.#notes.set(key, { file, text, lastWritten: this.#notes.get(key)?.lastWritten ?? null, companion: theirs })
		this.exists = this.#notes.has(mainPart)
		this.#takeOutside(result, this.companion, false)
		// Another device recorded a new PDF (a page tool, or a replacement): is this one behind now?
		if (result.companion.header.sha256 !== before.sha256) void this.#checkVersion()
	}

	/**
	 * Acts on a change found on disk (`outsideChange`), the same from the change event and from inside a write:
	 * the side not kept goes to a conflict copy, and what's shown becomes the result.
	 * @param ours - our side as the result was worked out from
	 * @param written - the result is on disk already (a write wrote it); otherwise the disk holds theirs
	 */
	#takeOutside(result: OutsideChange, ours: Companion, written: boolean): void {
		// The note on disk stands over ours: our latest (with any change made meanwhile) is the conflict copy.
		const copy = result.conflictCopy && !result.write ? this.companion : result.conflictCopy
		if (copy) void this.#writeConflictCopy(copy)
		const changedMeanwhile = this.companion !== ours
		const next = changedMeanwhile && result.write ? outsideChange(ours, this.companion, result.companion, true, this.#sha).companion : result.companion
		this.#pending = result.write && (!written || changedMeanwhile)
		if (!same(next, this.companion)) this.#set(next, null)
		if (this.#pending) this.#schedule()
	}

	/** A note was deleted, or renamed to something that isn't a companion note's name: it has left the PDF. */
	#left(key: PartKey): void {
		if (this.#closed) return
		this.#notes.delete(key)
		this.exists = this.#notes.has(mainPart)
		// Unsaved changes make a new note; without any, its annotations went with it. The header stays, so new
		// annotations keep the page numbering and the PDF version it records.
		if (!this.#pending) this.#set({ ...this.#base(), header: this.companion.header }, null)
	}

	/* ── Writing ─────────────────────────────────────────────────────────── */

	#schedule(): void {
		if (this.#closed) return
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
		// A note that arrived at the companion path before its event did is this PDF's note (its text unread: any
		// text in it is a change made elsewhere, merged below).
		const arrived = this.#notes.has(mainPart) ? null : this.app.vault.getFileByPath(this.path)
		if (arrived) this.#notes.set(mainPart, { file: arrived, text: '', lastWritten: null, companion: emptyCompanion() })
		const linkpath = this.app.metadataCache.fileToLinktext(this.pdf, this.path, false)
		if (!this.#notes.size) {
			await this.#create(companion, linkpath)
			return
		}
		// (Which side of two renumberings goes with this PDF is decided by its SHA-256.)
		this.#sha ??= (await this.#fingerprint())?.sha256 ?? null
		const split = keepsSplit([...this.#notes.values()].reduce((sum, note) => sum + note.text.length, 0), this.#isSplit())
		const layout = layoutCompanion(companion, split)
		let outside: OutsideChange | null = null
		for (const [key, note] of layout) {
			const known = this.#notes.get(key)
			if (known && sameNote(known.companion, note)) continue
			if (!known) {
				await this.#createNote(key, note, linkpath)
				continue
			}
			let found: OutsideChange | null = null
			let theirs: Companion | null = null
			let wrote = note
			const written = await this.app.vault.process(known.file, (current) => {
				// Changed elsewhere since it was last read, and that change hasn't reached this store yet: decided now.
				theirs = current !== known.text && current !== known.lastWritten ? readCompanionNote(current).companion : null
				found = theirs ? outsideChange(this.#base(), companion, this.#withNote(key, theirs), true, this.#sha) : null
				if (found) wrote = layoutCompanion(found.companion, split).get(key) ?? { ...emptyCompanion(), header: found.companion.header }
				const text = found && !found.write ? current : writeCompanionNote(current, wrote, linkpath)
				known.lastWritten = text
				return text
			})
			known.text = written
			const result = found as OutsideChange | null
			known.companion = result && !result.write ? theirs! : wrote
			if (result) {
				// The other notes are written by the next save, from what this merge shows.
				outside = result
				break
			}
		}
		if (!outside) await this.#emptyParts(layout)
		this.exists = this.#notes.has(mainPart)
		if (outside) this.#takeOutside(outside, companion, true)
		// Changes made while the write was under way are still unsaved (and have their own save coming).
		else this.#pending = this.companion !== companion
		// In parts, a merge may leave other notes behind what's shown: they are written next.
		if (!this.#pending && this.#notes.size > 1 && this.#behind()) {
			this.#pending = true
			this.#schedule()
		}
	}

	/** Whether a note on disk holds other annotations than the companion shown would write to it. */
	#behind(): boolean {
		const layout = layoutCompanion(this.companion, this.#isSplit())
		for (const [key, note] of layout) {
			const known = this.#notes.get(key)
			if (known ? !sameNote(known.companion, note) : !isEmptyCompanion(note)) return true
		}
		for (const key of this.#notes.keys()) if (key !== mainPart && !layout.has(key)) return true
		return false
	}

	/**
	 * A note a save makes: the PDF's first, or a part (the companion just split, or ink reached a new range of
	 * pages). Its create event is handled after this, and finds the text written.
	 */
	async #createNote(key: PartKey, companion: Companion, linkpath: string): Promise<void> {
		const text = writeCompanionNote(null, companion, linkpath)
		const file = await this.app.vault.create(partPath(this.pdf.path, key), text)
		this.#notes.set(key, { file, text, lastWritten: text, companion })
	}

	/**
	 * Parts the companion no longer uses (it joined, or their annotations went elsewhere), moved to the trash.
	 * One changed elsewhere since it was read stays: its change is merged when its event arrives.
	 */
	async #emptyParts(layout: ReadonlyMap<PartKey, Companion>): Promise<void> {
		for (const [key, known] of [...this.#notes]) {
			if (key === mainPart || layout.has(key)) continue
			const current = await this.app.vault.read(known.file)
			if (current !== known.text && current !== known.lastWritten) continue
			this.#notes.delete(key)
			await moveToTrash(this.app, known.file)
		}
	}

	/** The PDF's first note, made with what there is (nothing, while there are no annotations). */
	async #create(companion: Companion, linkpath: string): Promise<void> {
		if (isEmptyCompanion(companion)) {
			this.#pending = false
			return
		}
		// Its PDF was deleted while the change waited to be saved: no note is made for a PDF that isn't there.
		if (this.app.vault.getFileByPath(this.pdf.path) !== this.pdf) {
			this.#pending = false
			this.#say(`The last annotations of “${this.pdf.name}” weren’t saved: the PDF was deleted.`)
			return
		}
		await this.#createNote(mainPart, companion, linkpath)
		this.exists = true
		this.#pending = this.companion !== companion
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
