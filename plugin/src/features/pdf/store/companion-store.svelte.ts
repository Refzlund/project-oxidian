import type { App, EventRef, TAbstractFile, TFile } from 'obsidian'
import { SvelteSet } from 'svelte/reactivity'
import { newId } from '@oxidian/drawing/model'
import { kindAndPlace } from '@oxidian/protocol'
import { frontmatterBlock } from '@oxidian/metadata'
import { applyEdits, type Edit } from '@oxidian/comments/section'
import { annotationLine, asWritten, companionPathFor, emptyCompanion, linelessNewPins, findFencedBlocks, holdsOwnText, pdfPathForCompanion, readCompanionNote, serializeCompanion, writeCompanionNote } from '../core/companion'
import { isEmptyCompanion, joinCompanion, joinedCopies, keepEditsOverMoves, keepsSplit, layoutInPlace, settleReturnedPart, withWritten, movesOutOfMain, notesBytes, layoutCompanion, mainPart, noteWrites, partOfPath, partPath, sameNote, withNoteChange, type JoinedCopy, type PartKey } from '../core/companion-parts'
import { companionNoteMerge } from '../core/note-merge'
import { pdfVersionState } from '../core/remap'
import { withPageLabels } from '../own/labels'
import type { Annotation, Companion, CompanionHeader } from '../core/types'
import type { QuoteMatch } from '../core/anchor'
import type { PreparedPages } from '../core/normalize'
import { isNumbered, matchRects, selectionOf, type PageTexts } from '../render/page-text'
import { companionFiles, lostToPlaceholder, wholeHere, writtenTimes } from './companion-files'
import { downloaded, downloadQueued, markUsed, onReconnect } from './on-demand'
import { moveToTrash } from './vault-trash'
import type { PdfFingerprint } from './fingerprint'
import { conflictCopyPath, outsideChange, type OutsideChange } from './outside'
import { confirmPlaced, placeAgain, placeOneAgain, problemsOf, type FoundPlace, type PlaceAgainOutcome } from './refind'
import type { LiveLink } from '../../../shared/live-view'
import { saveOnQuit } from '../../../shared/quit-saves'
import { reported } from '../../../shared/reported'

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
	→ GOTCHA: changes on disk are merged in two places with ONE rule (`#take`): when the note's change event
	  arrives, and inside a write that finds the note changed before its event did (the only way in while the
	  store is still loading). The write then leaves that note as it is, merges it, and writes the merge in a
	  next pass of the same save (`#write`), so a save never ends with the notes behind what's shown.
	→ KEY: a note too big for one is kept in parts by page range (`core/companion-parts.ts`). The store holds ONE
	  companion and keeps what it knows of each note on disk apart (`#notes`); a change in one note is that
	  note's own change, made to the whole (`withNoteChange`), and a save writes only the notes whose
	  annotations changed, in the order that never leaves an annotation in no note (`noteWrites`). A part left
	  empty goes to the trash (kept with its block emptied when it holds text of its own), unless it changed
	  elsewhere first: its change is merged when its event arrives, and the next save empties it.
	→ GOTCHA: a note that sync's on demand holds as a placeholder (its frontmatter only) is downloaded before
	  it is read, the main note first (`store/on-demand.ts`), and while any note isn't whole here the
	  annotations are read-only and nothing is written or trashed. Read as empty, a placeholder main note let
	  ink be drawn against a fresh numbering (saved on the wrong page once the note came down), and a
	  placeholder part was trashed and deleted by sync on every device.
	→ GOTCHA: sync's record of a placeholder, kept by path, can lag the disk: sync writes an eviction before it
	  records it, and records a move of the PDF (the note follows it) only when its queue gets to it. So a
	  main note whose text has no annotations block is never taken on that record alone when the store is
	  waiting for it, or knew it with a block, or knew it without one and the text is just its frontmatter
	  (`#mayBePlaceholder`): sync's queue is asked first (`#notHere`, `#fetchMissing`), and its answer comes
	  after any eviction or move it holds. The placeholder keeps the note's properties, so they prove nothing.
	→ NOTE: opening the PDF tells sync its notes are in use (`markUsed`), and sync keeps every mark, so its
	  clean-up of unused files leaves them while the PDF is open, unless the PDF stays open past sync's quiet
	  period, or the clean-up was clearing a note at the moment it was opened. A note cleared while open is
	  waited for, never lost. Ink not saved yet can't be written then, and
	  if the PDF closes before the note is back, it goes to a copy beside the note, said by the closing view
	  (`#keepUnsaved`): kept, but not in the note.
	→ NOTE: a note that can't be downloaded is asked for again when sync connects again (`onReconnect`) and on
	  *Try again* (`retry`), and comes in when sync downloads it for any other reason (its change event);
	  `notesMissing` tells it apart from a PDF the note has moved on from, for what the view says.
	→ KEY: bound live (a pane showing the PDF is sync's `LiveHost` for the main note, `pdf-view.ts`), the live
	  document is the truth and sync neither reads nor writes the file (it holds the note): a change is saved at
	  once, not 1.5 s later, and the main note's text as written goes to everyone with it open (`liveText`);
	  another device's text is taken as that note's change made elsewhere and written to the file here
	  (`liveIncoming`). Only a companion in ONE note is bound (`liveFile`): one in parts stays synced as files.
	→ KEY: comment threads (the shared comments system's section of the main note) are written through
	  `writeComments`, never through `change`: unsaved annotations are saved first, on their own, and the thread's
	  lines go out as a second save that changes only the section (`Docs/Comments (design).md` → The section).
	  `noteText` and `onNoteText` give the main note's text as this store knows it, for the comments host.
*/

/**
 * Tells one listener of a change the store holds already: an error of what shows it stops neither the other listeners nor
 * the save and the sending that follow.
 */
const told = (listener: () => void) => void reported('PDFs: something showing the annotations failed.', listener)

/** What `#writeNote` answers when what the store knew of the note was replaced while the write waited. */
const replaced = Symbol('replaced')

/** The longest wait between attempts at a save that keeps failing (ms). */
const maxRetryDelay = 60_000

/** Saves wait this long after the last change (ms), as drawing embeds do. */
export const saveDelay = 1500

/**
 * With somebody else in the PDF, a save waits no longer than this after the first unsaved change (ms), however busily
 * this person draws: `saveDelay`, or `savePace` times what the last save took, so that a note of some megabytes on a
 * phone doesn't stop the pen every other stroke. Never longer than `longestSaveWait`: the others are shown the
 * preview of a mark for ten seconds (`arrivalMs`).
 */
const savePace = 10
const longestSaveWait = 7000

/** With somebody else in the PDF, its first save waits this long at most for the PDF to be hashed (ms): a large one takes a phone seconds. */
const firstHashWait = 150

/**
 * A main note joined elsewhere, its parts' removal not here yet, is saved in place (`#layout`) for this long after
 * it arrived (ms). The removal (file sync takes up to 30 s) has arrived by then, or isn't coming: saves then lay
 * the companion out sized without the stale parts, so the main note takes what they hold and they empty into it.
 * → GOTCHA: what only the stale parts held (the join's deletions) comes back that way, for everyone. Sized with
 *   them, the save cut the main note instead, and a part it didn't change was then removed with its pages.
 */
export const disagreeSettleMs = 120_000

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
	/**
	 * Those texts as the pages show them, parts moved elsewhere where they are now: for looking for the words of one
	 * mark again, which belongs where they're seen. Absent where that is no different.
	 */
	shownTexts?(): PageTexts | null
	/** Tells the person something about the annotations (a notice); one source of a shared store is asked. */
	say(message: string): void
	/** Whether somebody else has the PDF open now: then changes are saved sooner (`#schedule`). Absent: nobody ever. */
	othersHere?(): boolean
	/**
	 * What this device kept for the PDF while it had no note (`withDeviceChoices`), for the note when it is first
	 * made; absent for a source that keeps none.
	 */
	deviceChoices?(): DeviceChoices
}

/** What a device keeps for a PDF while it has no companion note (design → A PDF without a companion note). */
export interface DeviceChoices {
	/** *Room to write* (0 or missing for none). */
	room?: number
	/** The page look (missing for none). */
	look?: string
}

/**
 * A new companion note's header with what this device kept for the PDF while it had no note: *Room to write* and
 * the page look move into the note, for every device. Anything the header already holds stays.
 */
export function withDeviceChoices(header: CompanionHeader, device: DeviceChoices): CompanionHeader {
	const moved = { ...header }
	if (device.room && header.roomToWrite === undefined) moved.roomToWrite = device.room
	if (device.look && header.look === undefined) moved.look = device.look
	return moved
}

/** Passes one save may make: each after a note found changed elsewhere, whose merge the next one writes. */
const writePasses = 4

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
	/**
	 * What it held as last read from elsewhere, or as this store made it: what the other devices are known to have
	 * had of it. This store's own later writes don't move it (`keepEditsOverMoves`). Unknown for a note met unread.
	 */
	agreed?: Companion
	/**
	 * The copies this store wrote into it since `agreed` (`withWritten`), by annotation id: edits of its own that the
	 * other devices may have seen, and so may move back in a join (`keepEditsOverMoves`). Kept in memory only.
	 */
	wrote?: Record<string, readonly Annotation[]>
}

/** `asWritten`; one that can't be written is held as it is: its save fails, says so, and is tried again. */
function heldAsWritten(annotation: Annotation): Annotation {
	try {
		return asWritten(annotation)
	} catch {
		return annotation
	}
}

/** Whether two companions write the same block (each annotation written only where it's another object). */
function same(a: Companion, b: Companion): boolean {
	const sameLines = (x: readonly Annotation[] = [], y: readonly Annotation[] = []) => x.length === y.length && x.every((annotation, i) => annotation === y[i] || annotationLine(annotation) === annotationLine(y[i]))
	const besides = (companion: Companion) => serializeCompanion({ ...companion, annotations: [], unplaced: [] })
	return a === b || (sameLines(a.annotations, b.annotations) && sameLines(a.unplaced, b.unplaced) && besides(a) === besides(b))
}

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
	/** The one that closed last: what is saved as it closes still asks it about the PDF. */
	#lastSource: CompanionSource | null = null
	#listeners = new Set<CompanionListener>()
	#events: EventRef[] = []
	/** Stops hearing sync connect again (`onReconnect`), when the store closes. */
	#stopReconnect: () => void
	/** The PDF's notes as last read or written, by part (`mainPart` for the note itself); none before it has one. */
	#notes = new Map<PartKey, KnownNote>()
	/** Changes not yet written. */
	#pending = false
	#timer: ReturnType<typeof setTimeout> | null = null
	/** Ends its saving as Obsidian quits, when the store closes. */
	#notOnQuit = saveOnQuit(() => this.flush(), () => this.#pending)
	#queue: Promise<void> = Promise.resolve()
	/** The local PDF's SHA-256 once worked out (to pick a side of a conflict); null before, or for a placeholder. */
	#sha: string | null = null
	#closed = false
	/** Saves that failed in a row (the next waits longer). */
	#failures = 0
	/** When the first change not yet in a save under way was made (`performance.now()`); null with none. */
	#unsavedSince: number | null = null
	/** What the last save took (ms). */
	#lastSaveTook = 0
	/** Once the PDF of a note made without its version is hashed (`#create`), and that waits to be saved. */
	#versionKnown: Promise<void> | null = null
	/**
	 * Notes on disk that aren't whole here (placeholders of sync's on demand): nothing is written meanwhile.
	 * Reactive, for `notesMissing`.
	 */
	#missing = new SvelteSet<PartKey>()
	/** The person was told some annotations aren't on this device yet. */
	#saidMissing = false
	/** Parts kept for text of their own, said once each. */
	#saidKept = new Set<PartKey>()
	/** Hear the main note's text change (`onNoteText`). */
	#textListeners = new Set<() => void>()
	/** The main note's text as last told to `#textListeners`. */
	#toldText = ''
	/** The PDF's own page labels as a view last read them (`rememberPageLabels`); undefined until one has. */
	#pageLabels: string[] | null | undefined = undefined
	/** Panes that said this person may only read (`setReader`). */
	#readers = new SvelteSet<object>()
	/** Sync's links to the main note, one per pane bound live (`attachLive`); empty while none is. */
	#links = new Set<LiveLink>()
	/**
	 * The main note's latest texts the live document held: a file holding one of them is behind the document, never
	 * an edit made elsewhere (a save of it coming back late, or the file before it followed the document).
	 */
	#liveTexts: string[] = []
	/** The main note's text the live document and this store last had in common; null while no pane is bound. */
	#agreedLive: string | null = null
	/** Its pane's binding threw, and what is saved here isn't sent until it works again (`liveFailing`). */
	#recovering = false
	/**
	 * The parts that were here, holding copies of what the main note holds, when that main note last arrived from
	 * elsewhere (or, on opening, older than it): a join elsewhere has left them behind. A part that changes
	 * elsewhere after it, or leaves, stops being one; nothing this device writes changes it. (`#layout`)
	 * → GOTCHA: not read off the notes' modification times. This device's own writes move those: a part written in
	 *   place looked newer than the main note, and the next pass cut the main note.
	 */
	#staleParts = new Set<PartKey>()
	/** When the main note last arrived from elsewhere (or the PDF was opened with stale parts), for `disagreeSettleMs`. */
	#mainArrivedAt = 0
	/**
	 * The parts a split of this device's own has written so far: a save that moved annotations out of the main note
	 * into them, before it writes the main note. Never stale (a main note arriving in between was written without
	 * them); writing the main note ends it.
	 * → GOTCHA: not every part written since the main note was. A part edit in an ordinary save made a part exempt
	 *   for good, and a join arriving after it cut the main note. Nor "a part still as this device wrote it": a part
	 *   this device split out earlier and never touched again is exactly what a join elsewhere leaves stale.
	 */
	#ownPartsAhead = new Set<PartKey>()
	/**
	 * A save of a bound companion in one note is under way (`#write`): if it splits it, `liveFile` waits for its end
	 * to say it can't be bound.
	 */
	#saving = false
	/** Taking another device's text in (`liveIncoming`): what changes meanwhile isn't sent back to it. */
	#takingLive = false
	/** How many changes of each note's file are still to be looked at (`#diskChanged`), and that file while one couldn't be taken in. */
	#toRead = new Map<PartKey, number>()
	#unreadFiles = new Map<PartKey, TFile>()
	/** Hear `liveFile` change (`onLiveFile`), and what they were last told. */
	#liveFileListeners = new Set<() => void>()
	#toldLiveFile: string | null = null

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
				// (A note waited for and deleted instead: nothing is waited for from it any more.)
				const waited = partOfPath(this.pdf.path, file.path)
				if (waited !== null && this.#missing.delete(waited) && !this.#missing.size) void this.#checkVersion()
			}),
			vault.on('rename', (file) => {
				// Still a companion's name: the pair is moving (the PDF follows). Any other name: it left its PDF.
				const key = this.#keyOfFile(file)
				if (key !== null) {
					if (!pdfPathForCompanion(file.path)) this.#left(key)
				} else this.#diskChanged(file)
			})
		)
		// Notes that couldn't be downloaded are asked for again when sync connects again.
		this.#stopReconnect = onReconnect(() => this.#reconnected())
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
	/** Let go of by every pane (`close`): it takes no change again; a pane showing the PDF again opens a new one. */
	get closed(): boolean {
		return this.#closed
	}

	get readOnly(): boolean {
		return this.status !== 'ready' || this.reader
	}

	/**
	 * Someone who may only read the annotations: bound live with read access to the note, or told so by a pane
	 * (`setReader`: the PDF's own presence says the person may only read it, while the note isn't bound). Nothing is
	 * changed or written here then (the server takes none of it).
	 */
	get reader(): boolean {
		for (const link of this.#links) if (link.readOnly) return true
		return this.#readers.size > 0
	}

	/**
	 * A pane says whether this person may only read the annotations, as far as it knows (the PDF's own presence,
	 * `pdf-live.ts`); `who` is the pane, which says false again when it lets go.
	 */
	setReader(who: object, reader: boolean): void {
		if (reader) this.#readers.add(who)
		else this.#readers.delete(who)
	}

	/**
	 * Some of the PDF's notes aren't whole on this device (sync keeps them on demand, and they haven't come
	 * down): why the annotations are read-only, when they are for this reason (*Try again*: `retry`).
	 */
	get notesMissing(): boolean {
		return this.#missing.size > 0
	}

	/** The PDF's page texts, from a pane showing it; null when none can read them. */
	get texts(): PageTexts | null {
		for (const source of this.#sources) {
			const texts = source.texts()
			if (texts) return texts
		}
		return null
	}

	/** Those texts as a pane shows them (`CompanionSource.shownTexts`); null when none says. */
	get #shownTexts(): PageTexts | null {
		for (const source of this.#sources) {
			const texts = source.shownTexts?.()
			if (texts) return texts
		}
		return null
	}

	/** A view lets go: unsaved changes are written, and the last one to go closes the store. */
	async close(source: CompanionSource): Promise<void> {
		this.#sources.delete(source)
		this.#lastSource = source
		await this.flush()
		// (Everything is saved but which version of the PDF it is of: without that, highlights aren't found again once the PDF is replaced.)
		if (!this.#sources.size && this.#versionKnown) {
			await this.#versionKnown
			await this.flush()
		}
		if (this.#sources.size || this.#closed) return
		// (A save that met changes made elsewhere pass after pass has more to write: written now, while it can be.)
		for (let more = 0; this.#pending && !this.error && more < 2; more++) await this.flush()
		if (this.#pending) await this.#keepUnsaved(source)
		this.#closed = true
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = null
		if (open.get(this.pdf) === this) open.delete(this.pdf)
		this.#notOnQuit()
		for (const ref of this.#events) this.app.vault.offref(ref)
		this.#stopReconnect()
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
	 * Keeps the PDF's own page labels, as a view read them, in the note's header (`own/labels.ts`), so links show
	 * them without opening the PDF. Kept only for the PDF the header is placed against (this PDF's SHA-256 is the
	 * header's: the labels were read from it), only when they change, and like any change only while changes
	 * are taken (`change`). Never a note made for them: a header alone makes none (`#create`); the note the
	 * first annotation makes gets them as it records the PDF (`#stamp`).
	 * @param labels - the labels shown (`pageLabelsOf`), or null when the PDF has none
	 * @param origin - as `change`'s
	 */
	rememberPageLabels(labels: string[] | null, origin: unknown = null): void {
		this.#pageLabels = labels
		// (Never equal while either is unknown: this PDF's is null then, the header's absent.)
		if (this.#sha !== this.companion.header.sha256) return
		this.change((c) => {
			const header = withPageLabels(c.header, labels)
			return header === c.header ? c : { ...c, header }
		}, origin)
	}

	/**
	 * The main note's text as this store last read or wrote it ('' while there is none): what its comments section
	 * holds. Annotations not saved yet aren't in it.
	 */
	get noteText(): string {
		return this.#notes.get(mainPart)?.text ?? ''
	}

	/** Calls `changed` whenever `noteText` changed (read from disk, or written here). Returns the unsubscribe. */
	onNoteText(changed: () => void): () => void {
		this.#textListeners.add(changed)
		return () => this.#textListeners.delete(changed)
	}

	/**
	 * Writes comment-thread edits into the main note's comments section, as their own save.
	 *
	 * Unsaved annotations are saved first, on their own (`flush`), so the section's save carries no change of the
	 * block: sync turns a whole-file save into one replacement from its first changed character to its last, and
	 * a reply must never carry someone's half-merged block. A PDF with no note yet gets one, made with its block
	 * empty and the section, so a first comment never waits for a note that only a write would make.
	 *
	 * → KEY: a comment's pin is saved through `saveChange`, never here: the comments host writes a new thread's
	 *   lines FIRST and its pin after, so a failure leaves a thread without a pin (detached, placed again from the
	 *   panel), never an invisible pin without a thread.
	 *
	 * @param section - the edits, worked out against the note's text as it is when they are applied
	 * @throws when changes are refused (read-only: the note waits for its PDF, or isn't on this device yet),
	 *   when unsaved annotations couldn't be saved first, or when the note isn't whole here (sync's placeholder
	 *   of it, recorded or not: then it is waited for, as a save waits); nothing of the section is written then
	 */
	async writeComments(section: (text: string) => readonly Edit[]): Promise<void> {
		this.#refuseChanges()
		await this.flush()
		// (Changes made since the flush began are unsaved, and fine: the section's save doesn't carry them.)
		if (this.error) throw new Error(`the annotations couldn’t be saved first: ${this.error}`)
		let failure: unknown = null
		this.#queue = this.#queue.then(() => this.#writeSection(section)).catch((error: unknown) => void (failure = error))
		await this.#queue
		if (failure) throw failure
	}

	/**
	 * Changes the companion and saves it now (a comment's pin put in or taken out), rather than 1.5 s later.
	 * @throws when changes are refused, or the save failed (the change stays, and is tried again with the
	 *   store's other changes: the caller takes it back when it must not stay)
	 */
	async saveChange(edit: (companion: Companion) => Companion, origin: unknown = null): Promise<void> {
		// (`change` refuses exactly when `#refuseChanges` throws, so its answer needs no second check.)
		this.#refuseChanges()
		this.change(edit, origin)
		await this.flush()
		if (this.error) throw new Error(`the annotations couldn’t be saved: ${this.error}`)
	}

	/** @throws when changes are refused now: the store closed, or read-only (the reason said). */
	#refuseChanges(): void {
		if (this.#closed) throw new Error('This PDF is no longer open')
		if (this.reader) throw new Error('You can only read the annotations of this PDF')
		if (this.readOnly) throw new Error(this.notesMissing ? 'Some of this PDF’s notes aren’t on this device yet' : 'The annotations can’t be changed now: they wait for the PDF they belong to')
	}

	/**
	 * Applies section edits to the main note on disk (`writeComments`). The note's block is never touched. When the
	 * note is as this store knows it, it knows the result as its own; otherwise (changed elsewhere, its event not
	 * heard yet) the result is left to arrive as a change made elsewhere, which merges that change. A note that is
	 * sync's placeholder (`downloaded`, `wholeHere`, `#mayBePlaceholder` with `lostToPlaceholder`) is never
	 * written: it is waited for (`#notHere`), as `#writeNote` does.
	 */
	async #writeSection(section: (text: string) => readonly Edit[]): Promise<void> {
		const notHere = (file: TFile) => {
			this.#notHere(mainPart, file)
			return new Error(`${file.name} isn’t on this device yet (sync on demand)`)
		}
		// (A part not here doesn't matter: only the main note's section is written, and it is checked below.)
		const known = this.#notes.get(mainPart) ?? this.#arrived(mainPart)
		if (!known) return this.#createForComments(section)
		if (!(await downloaded(known.file.path))) throw notHere(known.file)
		// → GOTCHA: a change taken in while this writes (arrived live, or read from disk) REPLACES the entry, on either
		//   side of the write: before it, the section must go into the new text; after it, the file the next change
		//   follows (`#follow`) is the new text, without the section. So it's written into the entry it was meant for,
		//   and written again, into the entry there is now, until no change came in meanwhile.
		for (let tries = 0; tries < writePasses; tries++) {
			const used = this.#notes.get(mainPart) ?? known
			await this.app.vault.process(used.file, (current) => {
				if (!wholeHere(mainPart, used.file.path, current) || this.#mayBePlaceholder(mainPart, current)) throw notHere(used.file)
				// Replaced before this runs: written on the next try, into what the store knows then.
				if (this.#notes.get(mainPart) !== used && this.#notes.has(mainPart)) return current
				const base = this.#writeBase(mainPart, used, current)
				const edits = section(base)
				if (!edits.length) return current
				const written = applyEdits(base, edits)
				if (base === used.text || current === used.lastWritten) {
					used.text = written
					used.lastWritten = written
				}
				return written
			})
			if ((this.#notes.get(mainPart) ?? known) === used) break
		}
		this.#announceText()
	}

	/** The PDF's first note, made for a comment: its block empty (unsaved annotations follow in their own save), and the section. */
	async #createForComments(section: (text: string) => readonly Edit[]): Promise<void> {
		if (this.app.vault.getFileByPath(this.pdf.path) !== this.pdf) throw new Error(`“${this.pdf.name}” is no longer in the vault`)
		this.#carryDeviceChoices()
		const empty: Companion = { ...emptyCompanion(), header: this.companion.header }
		const base = writeCompanionNote(null, empty, this.app.metadataCache.fileToLinktext(this.pdf, this.path, false))
		const text = applyEdits(base, section(base))
		const file = await this.app.vault.create(this.path, text)
		this.#notes.set(mainPart, { file, text, lastWritten: text, companion: empty, agreed: empty })
		this.exists = true
		this.#announceText()
	}

	/** Tells `onNoteText` listeners when the main note's text differs from what they were last told. */
	#announceText(): void {
		this.#announceLiveFile()
		const text = this.noteText
		if (text === this.#toldText) return
		this.#toldText = text
		for (const listener of [...this.#textListeners]) told(listener)
		// Bound live: what the note now holds goes to everyone with it open (not back to the device it came from).
		if (!this.#takingLive) for (const link of [...this.#links]) link.changed()
	}

	/**
	 * Searches one annotation's quote again in the PDF as it is now and places it where it is found (the Notes
	 * tab's *Search for its quote again*, `placeOneAgain`): exactly, off both lists; approximately, under
	 * *Check this*; not at all, left as it was.
	 * @returns the outcome; `refused` when changes are refused (`readOnly`) or no pane can read the PDF's text
	 */
	async placeOneAgain(id: string): Promise<PlaceAgainOutcome | 'refused'> {
		const texts = this.#shownTexts ?? this.texts
		if (this.readOnly || this.#closed || !texts) return 'refused'
		const { prepared, placeOf } = await this.#searchable(texts)
		let outcome: PlaceAgainOutcome = 'no-quote'
		// (Worked out from the companion as it is when the change lands, not as it was before the texts were read.)
		const changed = this.change((c) => {
			const result = placeOneAgain(c, id, prepared, placeOf)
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
		this.#queue = this.#queue.then(() => this.#timedWrite()).then(
			() => {
				this.#failures = 0
				this.error = null
			},
			(error: unknown) => this.#failed(error)
		)
		return this.#queue
	}

	/** `#write`, timed for how soon the next save may come (`#saveWait`). */
	async #timedWrite(): Promise<void> {
		this.#unsavedSince = null
		const began = performance.now()
		await this.#write()
		this.#lastSaveTook = performance.now() - began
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

	/**
	 * *Try again*: asks sync again for the notes that couldn't be downloaded, and says so when some still can't
	 * be (an explicit request is always answered). On its own the store asks again only when sync connects again
	 * (`#reconnected`), never on `pdfChanged`: the view awaits that on every open, right after the store's own load
	 * asked, and a download that can't reach the server may take long.
	 */
	async retry(): Promise<void> {
		await this.#fetchMissing()
		await this.#checkVersion()
		if (this.#missing.size) this.#say(`Some notes of “${this.pdf.name}” still couldn’t be downloaded, so its annotations stay read-only. Check that this device is online, then try again.`)
	}

	/** Sync connected again: the notes that couldn't be downloaded are asked for (said only if asked by hand). */
	#reconnected(): void {
		if (!this.#missing.size) return
		this.#fetchMissing()
			.then(() => this.#checkVersion())
			.catch((error: unknown) => console.error(`[Oxidian] PDFs: the notes of ${this.pdf.path} couldn’t be asked for again after sync reconnected`, error))
	}

	/* ── Bound live ──────────────────────────────────────────────────────── */

	/**
	 * The note a pane may be bound live to: the main note, when the companion is in it alone, every note is whole
	 * here, and the store is open; null otherwise (no note yet, in parts, or waiting for sync's on demand: synced as
	 * files then, the others' pointers still live through the PDF's own presence).
	 * → GOTCHA: a save that splits the companion makes the parts before it trims the main note, and sync lets go of a
	 *   note by writing its live document over the file. Let go in between, the whole companion came back into the
	 *   main note, every part's annotations in two notes. So the main note stays bound until the save is done and its
	 *   trimmed text is in the live document (`#saving`, `#write`).
	 * → GOTCHA: a companion in parts is never bound. Bound, a device whose parts were behind (a join arriving live
	 *   before the parts' deletions) counted them in its own size, split again and sent the trimmed main note to
	 *   everyone: every annotation past page 50 gone on both devices.
	 */
	liveFile(): string | null {
		if (this.#closed || this.#missing.size || (this.#isSplit() && !this.#saving)) return null
		return this.#notes.get(mainPart)?.file.path ?? null
	}

	/** Calls `changed` whenever `liveFile` changed (a pane binds or lets go then). Returns the unsubscribe. */
	onLiveFile(changed: () => void): () => void {
		this.#liveFileListeners.add(changed)
		return () => this.#liveFileListeners.delete(changed)
	}

	#announceLiveFile(): void {
		const file = this.liveFile()
		if (file === this.#toldLiveFile) return
		this.#toldLiveFile = file
		for (const listener of [...this.#liveFileListeners]) told(listener)
	}

	/**
	 * A pane was bound live (`link`) or let go (null, with the link it had). Changes waiting are saved, and so sent, at
	 * once; let go of by every pane, saves wait `saveDelay` again.
	 */
	attachLive(link: LiveLink | null, was?: LiveLink | null): void {
		if (was) this.#links.delete(was)
		if (link) this.#links.add(link)
		else if (!this.#links.size) {
			this.#liveTexts = []
			this.#agreedLive = null
			this.#recovering = false
		}
		if (this.#pending) this.#schedule()
	}

	/** The main note's text to be in the live document: as last written here or read (changes are written at once). */
	liveText(): string {
		return this.noteText
	}

	/**
	 * Another device's text of the main note arrived live (or the document's at binding): taken as that note's change
	 * made elsewhere (`#take`, merged with unsaved changes here), and the file follows it, since sync doesn't write a
	 * note it holds.
	 * → KEY: a change saved here that an error kept from being sent (`liveFailing`) is merged with it, as the saved text
	 *   already holds it: taken as the note's own state, it would be read as deleted by the others. Only then: otherwise
	 *   what is saved is sent before anything else arrives, and one arriving in the middle of a save is met by the save.
	 * @returns whether changes made here are still to be sent (saved, then sent: `#announceText`)
	 */
	liveIncoming(text: string): boolean {
		const known = this.#notes.get(mainPart)
		if (!known || this.#closed) {
			this.#rememberLive(text)
			return false
		}
		const agreed = this.#agreedLive
		const unsent = this.#recovering && agreed !== null && known.text !== agreed && known.text !== text && !this.reader
		const taken = unsent ? this.#withUnsent(known, agreed, text) : text
		if (taken !== known.text) {
			const was = known.text
			this.#takingLive = true
			try {
				this.#take(mainPart, known.file, taken)
			} finally {
				this.#takingLive = false
			}
			this.#queue = this.#queue.then(() => this.#follow(known.file, was)).catch((error: unknown) => console.error(`[Oxidian] PDFs: ${known.file.path} couldn’t be written with what arrived live`, error))
		}
		this.#rememberLive(text)
		return this.#pending || taken !== text
	}

	/**
	 * `text` with what was saved here since `agreed` and never sent. Where the two can't be put into one text, what was
	 * saved counts as unsaved again, and `#take` merges it (two page tools at once: the one not kept goes to a copy).
	 */
	#withUnsent(known: KnownNote, agreed: string, text: string): string {
		const merged = companionNoteMerge(agreed, known.text, text)
		if (merged !== null) return merged
		const { companion } = readCompanionNote(agreed, known.companion)
		this.#notes.set(mainPart, { ...known, text: agreed, companion, agreed: companion })
		this.#pending = true
		return text
	}

	/** The view's binding threw, so nothing of it is sent (true), or it is read and sent again (`LiveHost.liveFailing`). */
	liveFailing(failing: boolean): void {
		this.#recovering = failing
	}

	/** Whether the main note's file changed and isn't taken in yet (`LiveHost.liveUnread`). */
	liveUnread(): boolean {
		return this.#isUnread(mainPart)
	}

	/** Whether the file of any of the PDF's notes changed and isn't taken in yet. */
	get unread(): boolean {
		return [...this.#toRead.keys(), ...this.#unreadFiles.keys()].some((key) => this.#isUnread(key))
	}

	#isUnread(key: PartKey): boolean {
		const file = this.#unreadFiles.get(key)
		// (Gone, or this PDF's no longer, it isn't waited for.)
		return this.#toRead.has(key) || (!!file && this.app.vault.getFileByPath(file.path) === file && partOfPath(this.pdf.path, file.path) === key)
	}

	/** Sync's link to the main note, of whichever pane has it bound live, and the PDF's other notes as their files have them. */
	get notes(): { link: LiveLink | null; unbound: { path: string; text: string }[] } {
		const link = [...this.#links].at(-1) ?? null
		const unbound = [...this.#notes].filter(([key]) => !link || key !== mainPart)
		return { link, unbound: unbound.map(([, { file, text }]) => ({ path: file.path, text })) }
	}

	/** Whether the main note as written here holds changes the live document lacks. */
	get unsent(): boolean {
		return this.#agreedLive !== null && this.noteText !== this.#agreedLive
	}

	/** The live document holds `text` now, this store's changes in it. */
	liveSent(text: string): void {
		this.#rememberLive(text)
	}

	#rememberLive(text: string): void {
		this.#agreedLive = text
		if (this.#liveTexts.includes(text)) return
		this.#liveTexts.push(text)
		if (this.#liveTexts.length > 20) this.#liveTexts.shift()
	}

	/** Whether a main note's text on disk is one the live document held before (the file behind it, not an edit). */
	#behindLive(key: PartKey, text: string): boolean {
		return key === mainPart && this.#links.size > 0 && this.#liveTexts.includes(text)
	}

	/**
	 * Writes the main note's text as the live document gave it into the file, unless the file holds an edit made
	 * elsewhere (another app): its own change event then merges it, and sends it on.
	 * @param was - the note's text as this store knew it before what arrived: a file still holding it isn't an edit
	 *   (a note read from disk and never written here has no `lastWritten` to tell by)
	 */
	async #follow(file: TFile, was: string): Promise<void> {
		// (What's known of the note is replaced as each text is taken: looked up as it is when the write runs.)
		const at = () => this.#notes.get(mainPart)
		if (this.#closed || at()?.file !== file) return
		const current = await this.app.vault.read(file)
		const known = at()
		if (!known || known.file !== file || current === known.text) return
		if (current !== known.lastWritten && current !== was && !this.#behindLive(mainPart, current)) return
		await this.app.vault.process(file, (now) => {
			const latest = at()
			if (now !== current || !latest || latest.file !== file) return now
			latest.lastWritten = latest.text
			return latest.text
		})
	}

	/* ── Reading ─────────────────────────────────────────────────────────── */

	async #load(): Promise<void> {
		const files = companionFiles(this.app.vault, this.pdf.path)
		// In use while the PDF is open: sync's clean-up of unused files leaves them meanwhile.
		for (const file of files.values()) markUsed(file.path)
		const unsure: [PartKey, TFile][] = []
		for (const [key, file] of files) {
			const text = (await downloaded(file.path)) ? await this.app.vault.read(file) : null
			if (text === null || !wholeHere(key, file.path, text)) {
				this.#missing.add(key)
				this.#sayMissing()
			} else if (key === mainPart && text === frontmatterBlock(text)) {
				// Its frontmatter alone: maybe sync's placeholder of it, still recorded at its old path while a move of
				// the PDF waits in sync's queue. Asked of the queue once loaded (`#notHere`). A note holding more (its
				// comments) isn't asked, so every open doesn't wait on sync's queue. → GOTCHA: what that leaves open: a
				// placeholder something wrote into while offline (comments) is taken if the PDF is opened while a move
				// of it waits in sync's queue. The design doc tells other features never to write into one.
				this.#missing.add(key)
				unsure.push([key, file])
			} else {
				const { companion } = readCompanionNote(text)
				this.#notes.set(key, { file, text, lastWritten: null, companion, agreed: companion })
			}
		}
		if (this.#notes.size) {
			this.exists = this.#notes.has(mainPart)
			this.#set(this.#base(), null)
		}
		// (Opened with a join elsewhere half here: nothing this session has written yet, so the times on disk tell.)
		const main = this.#notes.get(mainPart)
		if (main) this.#mainArrived((note) => note.file.stat.mtime < main.file.stat.mtime)
		this.#announceText()
		await this.#checkVersion()
		for (const [key, file] of unsure) this.#notHere(key, file)
	}

	/**
	 * A note that isn't whole here any more (sync's on demand cleared it): never taken for a note emptied. The
	 * annotations are read-only until it is downloaded again; its download's change brings it back.
	 */
	#notHere(key: PartKey, file: TFile): void {
		this.#missing.add(key)
		this.#announceLiveFile()
		this.status = 'waiting'
		// (Asked of sync's queue, whether or not sync has recorded the placeholder yet: it runs after the eviction,
		// or a move of the PDF, that it holds.)
		downloadQueued(file.path)
			.then(async (done) => {
				if (!done) {
					console.error(`[Oxidian] PDFs: ${file.path} isn’t on this device, and couldn’t be downloaded`)
					return this.#sayMissing()
				}
				if (await this.#arrive(key, file)) await this.#checkVersion()
			})
			.catch((error: unknown) => console.error(`[Oxidian] PDFs: ${file.path} could not be downloaded or read`, error))
	}

	/**
	 * A note waited for that should be whole now (downloaded, or never sync's): read, and taken when it is. Its
	 * download's change event usually brought it in already; a main note sync never held, whose block was taken
	 * out by hand, arrives only here (no download writes it).
	 * @returns whether it was the last note waited for (the PDF is to be checked again)
	 */
	async #arrive(key: PartKey, file: TFile): Promise<boolean> {
		if (!this.#missing.has(key)) return false
		const text = await this.app.vault.read(file)
		// (A main note is whole as it is, block or none; a part needs its block. Asked after the read: a note
		// cleared again meanwhile is waited for still.)
		if (!this.#missing.has(key) || !wholeHere(key, file.path, text)) return false
		this.#missing.delete(key)
		if (text !== this.#notes.get(key)?.text) this.#take(key, file, text)
		return !this.#missing.size
	}

	/**
	 * Asks sync again for each note that isn't whole here, and takes those that come down. Asked of sync's queue,
	 * never of its record alone: a move of the PDF waiting there hasn't moved the record of a placeholder yet, so
	 * the record at the new path says "whole" for a note that isn't.
	 */
	async #fetchMissing(): Promise<void> {
		for (const key of [...this.#missing]) {
			const file = this.app.vault.getFileByPath(partPath(this.pdf.path, key))
			if (file && (await downloadQueued(file.path))) await this.#arrive(key, file)
		}
	}

	/** Says once why the annotations are read-only while some notes aren't on this device. */
	#sayMissing(): void {
		if (this.#saidMissing) return
		this.#saidMissing = true
		this.#say(`Some notes holding the annotations of “${this.pdf.name}” aren’t on this device yet (sync keeps them on demand) and couldn’t be downloaded, so the annotations can’t be changed until they are. Choose “Try again” above the pages once you’re online.`)
	}

	/**
	 * The companion the notes on disk hold together (empty with no note).
	 * @param notes - what each holds: as last read or written, unless given
	 */
	#base(notes: ReadonlyMap<PartKey, Companion> = new Map([...this.#notes].map(([key, note]) => [key, note.companion]))): Companion {
		if (!notes.size) return emptyCompanion()
		return joinCompanion(notes, writtenTimes(this.#notes))
	}

	/**
	 * Whether the main note's text may be sync's placeholder of it although sync's record, kept by path, doesn't
	 * say so yet: sync writes an eviction before it records it, and records a move of the PDF (the note follows
	 * it) only when its queue gets to it. A placeholder is the note's frontmatter alone, properties and all, so a
	 * text with no annotations block is suspect when the note is waited for already, when the note had a block, or,
	 * for a note made for comments first, when it is exactly the frontmatter of what it held. Such a text is
	 * waited for (`#notHere`), never taken for every annotation deleted, and taken once sync's queue answers
	 * (`#arrive`): its answer comes after any eviction or move it holds. The same text written by hand (the block
	 * taken out, the note emptied to its frontmatter) waits that long too, which is the queue's time, however long
	 * it is busy.
	 */
	#mayBePlaceholder(key: PartKey, text: string): boolean {
		if (key !== mainPart || findFencedBlocks(text).length) return false
		if (this.#missing.has(key)) return true
		const known = this.#notes.get(key)
		return !!known && lostToPlaceholder(known.text, text)
	}

	/** Whether the notes are in parts now. */
	#isSplit(): boolean {
		for (const key of this.#notes.keys()) if (key !== mainPart) return true
		return false
	}

	/** Compares the local PDF with the note's header, and acts on it (see the file's notes). */
	async #checkVersion(): Promise<void> {
		// A note not whole here: what's shown may lack its annotations, so nothing changes until it is. (Said where a
		// download is known to have failed, not here: a note may only be waiting for sync's queue to answer.)
		if (this.#missing.size) {
			this.status = 'waiting'
			return
		}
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
		const { prepared, placeOf } = await this.#searchable(texts)
		const next = placeAgain(this.companion, prepared, { id: newId(), sha256: local.sha256, size: local.size, count: texts.count }, placeOf)
		this.#pending = true
		this.#set(next, null)
		const { couldntPlace, checkThis } = problemsOf(next)
		if (couldntPlace.length || checkThis.length) this.#say(`This PDF changed. Annotations were placed again: ${checkThis.length} to check, ${couldntPlace.length} couldn’t be placed (see the Notes tab).`)
		await this.flush()
	}

	/**
	 * The PDF's page texts ready for finding quotes in, and a found quote's place from its page's text runs: its
	 * rectangles and the `selection=` numbers of the words found (the old ones count the old PDF's runs).
	 */
	async #searchable(texts: PageTexts): Promise<{ prepared: PreparedPages; placeOf: (match: QuoteMatch) => FoundPlace }> {
		const [prepared, pages] = await Promise.all([texts.all(), texts.pages()])
		const placeOf = (match: QuoteMatch): FoundPlace => {
			const page = pages[match.page - 1]
			if (!page) return {}
			const numbers = selectionOf(page, match.start, match.end)
			return { quads: matchRects(page, match.start, match.end), ...(numbers && isNumbered(page, numbers[0], numbers[2]) ? { selection: numbers } : {}) }
		}
		return { prepared, placeOf }
	}

	#aSource(): CompanionSource | null {
		return this.#sources.values().next().value ?? this.#lastSource
	}

	async #fingerprint(): Promise<PdfFingerprint | null> {
		return this.#aSource()?.fingerprint() ?? null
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

	/** Whether a note's text on disk is one this store wrote, read or was sent: nothing changed it elsewhere. */
	#isKnown(key: PartKey, text: string): boolean {
		const known = this.#notes.get(key)
		return text === (known?.text ?? '') || text === known?.lastWritten || this.#behindLive(key, text)
	}

	/**
	 * A text found in a note's file that is none of this store's: bound live, what is taken in here goes to everyone, so sync is asked first
	 * (`LiveLink.mayTakeIn`). Where another file may have been put there, every pane is let go of by the time this is done, and the text is
	 * taken in as that of a note that isn't live.
	 * @param had - what the file held before, as this store last wrote or read it
	 */
	async #askAbout(key: PartKey, text: string, had = this.#notes.get(key)?.lastWritten ?? this.#notes.get(key)?.text ?? ''): Promise<void> {
		const [link] = this.#links
		if (key === mainPart) await link?.mayTakeIn?.(text, had)
	}

	#diskChanged(file: TAbstractFile): void {
		// (A change while the constructor is still reading, a download it asked for: `#load` reads the file after it.)
		const changed = this.#keyOf(file)
		if (changed === null || this.#closed || !this.ready) return
		this.#toRead.set(changed, (this.#toRead.get(changed) ?? 0) + 1)
		let isTaken = false
		void this.ready.then(async () => {
			const key = this.#keyOf(file)
			if (key === null) return
			// (With unsaved changes, two renumberings may meet: the side kept is the one whose PDF this is. Worked out
			// before the read, so nothing is awaited between reading the file and taking it in.)
			if (this.#pending) this.#sha ??= (await this.#fingerprint())?.sha256 ?? null
			const read = () => this.app.vault.read(file as TFile)
			let text = await read()
			// (Read again once asked about, for the same reason.)
			for (let asked = ''; text !== asked && this.#links.size && !this.#isKnown(key, text); text = await read()) await this.#askAbout(key, (asked = text))
			// Not whole here (sync's on demand cleared it): waited for, never taken for a note emptied.
			if (!wholeHere(key, file.path, text) || this.#mayBePlaceholder(key, text)) return this.#notHere(key, file as TFile)
			const arrived = this.#missing.delete(key)
			const known = this.#notes.get(key)
			if (this.#isKnown(key, text)) {
				if (!known) {
					const { companion } = readCompanionNote(text)
					this.#notes.set(key, { file: file as TFile, text, lastWritten: null, companion, agreed: companion })
				}
			} else this.#take(key, file as TFile, text)
			this.#unreadFiles.delete(key)
			isTaken = true
			this.#announceLiveFile()
			// The last note waited for is here: the annotations can be changed again, once the PDF is checked.
			if (arrived && !this.#missing.size) await this.#checkVersion()
		}).catch((error: unknown) => {
			// (Not taken in: the next save finds it in the file, and merges it before it writes.)
			if (!isTaken) this.#unreadFiles.set(changed, file as TFile)
			console.error(`[Oxidian] PDFs: could not take in ${file.path} after it changed. ${kindAndPlace(error)}`)
		}).finally(() => {
			const left = this.#toRead.get(changed)! - 1
			if (left) this.#toRead.set(changed, left)
			else this.#toRead.delete(changed)
		})
	}

	/**
	 * Takes a note's text as changed elsewhere: shown as is, or merged with unsaved changes here. It is that
	 * note's own change (`withNoteChange`), against what the store knew of it, made to the whole: never the notes
	 * joined again, which let a copy in another note shadow an edit or a deletion made in this one.
	 * @param held - met inside a save: what the notes held before it began. The other device changed the disk
	 *   as it was then; the notes this save wrote since are ours, and go to the conflict copy when theirs stands.
	 */
	#take(key: PartKey, file: TFile, text: string, held?: ReadonlyMap<PartKey, Companion>): void {
		const before = this.companion.header
		const had = this.#notes.get(key)?.companion ?? emptyCompanion()
		const theirs = readCompanionNote(text, had).companion
		const base = this.#base(held)
		// (The other notes as they are now: a part this device or file sync put here is where a trimmed note's pages went.)
		const others = new Map([...this.#notes].filter(([other]) => other !== key).map(([other, note]) => [other, note.companion]))
		// A join elsewhere moving annotations this device has changed in a part since: those changes stay (and are saved).
		const moved =
			key === mainPart
				? keepEditsOverMoves(withNoteChange(base, key, had, theirs, others), had, theirs, new Map([...this.#notes].filter(([other]) => other !== key).map(([other, note]) => [other, { held: note.companion, agreed: note.agreed, wrote: note.wrote }])))
				: this.#returnedPart(key, theirs, withNoteChange(base, key, had, theirs, others))
		const outside = outsideChange(base, this.companion, moved.companion, this.#pending, this.#sha)
		const result = moved.kept ? { ...outside, write: true } : outside
		this.#notes.set(key, { file, text, lastWritten: this.#notes.get(key)?.lastWritten ?? null, companion: theirs, agreed: theirs })
		if (key === mainPart) this.#mainArrived()
		else this.#staleParts.delete(key)
		this.exists = this.#notes.has(mainPart)
		this.#takeOutside(result)
		this.#announceText()
		// Another device recorded a new PDF (a page tool, or a replacement): is this one behind now?
		if (result.companion.header.sha256 !== before.sha256) void this.#checkVersion()
	}

	/**
	 * Acts on a change found on disk (`outsideChange`): the side not kept goes to a conflict copy, and what's
	 * shown becomes the result, saved when it differs from the disk (our unsaved changes merged in).
	 */
	#takeOutside(result: OutsideChange): void {
		// The note on disk stands over ours: our latest is the conflict copy.
		const copy = result.conflictCopy && !result.write ? this.companion : result.conflictCopy
		if (copy) void this.#writeConflictCopy(copy)
		this.#pending = result.write
		if (!same(result.companion, this.companion)) this.#set(result.companion, null)
		if (this.#pending) this.#schedule()
	}

	/** A note was deleted, or renamed to something that isn't a companion note's name: it has left the PDF. */
	#left(key: PartKey): void {
		if (this.#closed) return
		const before = this.#base()
		this.#missing.delete(key)
		this.#notes.delete(key)
		this.#staleParts.delete(key)
		this.exists = this.#notes.has(mainPart)
		this.#announceText()
		// Its annotations went with it, but for what unsaved changes here touched: those are kept and saved (merged as
		// any change elsewhere is). The header stays, so new annotations keep the page numbering and the PDF version.
		// → GOTCHA: keeping everything shown while a save was pending brought back every annotation a join elsewhere
		//   had deleted from the parts it then removed.
		const theirs = { ...this.#base(), header: this.companion.header }
		this.#takeOutside(outsideChange(before, this.companion, theirs, this.#pending, this.#sha))
	}

	/**
	 * The main note arrived from elsewhere: the parts here holding copies of what it holds are left behind by it
	 * (`#staleParts`).
	 * @param older - which of those parts count (on opening: only those written before the main note)
	 */
	#mainArrived(older: (note: { file: TFile }) => boolean = () => true): void {
		const main = this.#notes.get(mainPart)
		if (!main) return
		const inMain = new Set([...main.companion.annotations, ...(main.companion.unplaced ?? [])].map((a) => a.id))
		this.#staleParts = new Set(
			[...this.#notes]
				.filter(([key, note]) => key !== mainPart && !this.#ownPartsAhead.has(key) && older(note) && [...note.companion.annotations, ...(note.companion.unplaced ?? [])].some((a) => inMain.has(a.id)))
				.map(([key]) => key)
		)
		if (this.#staleParts.size) this.#mainArrivedAt = Date.now()
	}

	/* ── Writing ─────────────────────────────────────────────────────────── */

	#schedule(): void {
		if (this.#closed) return
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#unsavedSince ??= performance.now()
		this.#timer = setTimeout(() => {
			this.#timer = null
			void this.flush()
		}, this.#saveWait())
	}

	/**
	 * How long the next save waits (ms).
	 * - Bound live, not at all: the others see a change only once it's written (`liveText`).
	 * - With somebody else in the PDF, nor does the save that makes its note: until the note is with everybody, their first
	 *   mark makes one too, and this person's marks are only a preview on their screens. After that, `longestSaveWait`.
	 * - Else until the person pauses.
	 */
	#saveWait(): number {
		if (this.#links.size) return 0
		if (!this.#othersHere()) return saveDelay
		if (!this.#notes.size && !this.#failures) return 0
		const longest = Math.min(longestSaveWait, Math.max(saveDelay, savePace * this.#lastSaveTook))
		return Math.min(saveDelay, Math.max(0, (this.#unsavedSince ?? performance.now()) + longest - performance.now()))
	}

	#othersHere(): boolean {
		return [...this.#sources].some((source) => source.othersHere?.() === true)
	}

	/**
	 * Saves what's shown, in passes: a pass that finds a note changed elsewhere leaves it as it is and merges it
	 * (`#take`), and the next pass writes the merge, so a save never ends with the notes behind what's shown.
	 */
	async #write(): Promise<void> {
		// (A save that splits a bound companion keeps its main note bound until the save is done: `liveFile`.)
		this.#saving = this.#links.size > 0 && !this.#isSplit()
		try {
			for (let pass = 0; this.#pending && pass < writePasses; pass++) if (!(await this.#writePass())) return
			// (Changes kept arriving between passes: the next save goes on from what they show.)
			if (this.#pending) this.#schedule()
		} finally {
			// The main note as written (trimmed, if this save split the companion) goes into the live document first:
			// the binding sends in a microtask queued when the note was written, so before this one. Only then is it
			// told it may let go.
			await Promise.resolve()
			this.#saving = false
			this.#announceLiveFile()
		}
	}

	/**
	 * One pass of a save (`#write`): the notes written in the order that never leaves an annotation in no note
	 * (`noteWrites`), each through `vault.process` and only while it is as this store last read or wrote it; then
	 * the parts no longer used emptied (`#emptyParts`).
	 * @returns whether another pass is needed now (a note was found changed elsewhere, and its merge is unsaved)
	 * @throws when a note isn't whole on this device (the save is tried again later)
	 */
	async #writePass(): Promise<boolean> {
		if (this.#missing.size) throw new Error('some of its notes aren’t on this device yet (sync on demand)')
		await this.#stamp(this.#notes.size > 0 || !this.#othersHere())
		if (!this.#notes.has(mainPart)) this.#arrived(mainPart)
		if (!this.#notes.size) this.#carryDeviceChoices()
		const companion = this.companion
		const linkpath = this.app.metadataCache.fileToLinktext(this.pdf, this.path, false)
		if (!this.#notes.size) {
			await this.#create(companion, linkpath)
			return false
		}
		// (Which side of two renumberings goes with this PDF is decided by its SHA-256.)
		this.#sha ??= (await this.#fingerprint())?.sha256 ?? null
		const layout = this.#layout(companion)
		const held = new Map([...this.#notes].map(([key, note]) => [key, note.companion]))
		const splits = movesOutOfMain(held, layout)
		for (const { key, companion: note } of noteWrites(held, layout)) {
			const known = this.#notes.get(key) ?? this.#arrived(key)
			if (!known) {
				await this.#createNote(key, note, linkpath)
				this.#wrote(key, splits)
				continue
			}
			const had = known.lastWritten ?? known.text
			const theirs = await this.#writeNote(key, known, note, linkpath)
			if (theirs === null) {
				known.wrote = withWritten(known.companion, known.agreed, known.wrote)
				this.#wrote(key, splits)
				continue
			}
			if (theirs === replaced) {
				// What it knew of the note was replaced while the write waited (a change taken in from disk or live):
				// nothing was written, and the next pass writes what's shown now, that change merged in.
				this.#pending = true
				return true
			}
			await this.#askAbout(key, theirs, had)
			// (Taken in meanwhile, by its own event.)
			if (this.#notes.get(key) !== known) return (this.#pending = true)
			try {
				this.#take(key, known.file, theirs, held)
			} catch (error) {
				// (Not taken in, it isn't this store's own write either: the next save mustn't write over it.)
				known.lastWritten = null
				throw error
			}
			// (Theirs may stand over ours: the notes this pass wrote before it are then behind what's shown.)
			if (!this.#pending && this.#behind()) this.#pending = true
			return this.#pending
		}
		await this.#emptyParts(layout, linkpath)
		this.exists = this.#notes.has(mainPart)
		// Changes made while the write was under way are still unsaved (and have their own save coming).
		this.#pending = this.companion !== companion
		// A part kept because it changed elsewhere meanwhile: emptied by the next save, once its change is merged.
		if (!this.#pending && this.#behind()) {
			this.#pending = true
			this.#schedule()
		}
		return false
	}

	/**
	 * Writes one note, if it is as this store last read or wrote it.
	 * @returns null when written; `replaced` when what the store knew of it was replaced while the write waited (a
	 *   change taken in meanwhile: nothing written, see `#writePass`); else its text on disk, changed elsewhere and
	 *   not yet heard of (left as it is)
	 * → GOTCHA: `known` is the store's entry when the save began, and a change taken in while the write waits
	 *   (`#take`, from disk or arrived live) REPLACES it. Writing then wrote the companion from before that change
	 *   over it, and the next pass took the file for an edit deleting what had arrived: lost on every device.
	 * @throws when it isn't whole on this device (sync's on demand cleared it, and it can't be downloaded)
	 */
	async #writeNote(key: PartKey, known: KnownNote, companion: Companion, linkpath: string): Promise<string | null | typeof replaced> {
		const notHere = () => {
			this.#notHere(key, known.file)
			return new Error(`${known.file.name} isn’t on this device yet (sync on demand)`)
		}
		if (!(await downloaded(known.file.path))) throw notHere()
		let theirs: string | null = null
		let stale = false
		let note = companion
		const written = await this.app.vault.process(known.file, (current) => {
			if (this.#notes.get(key) !== known) {
				stale = true
				return current
			}
			// Cleared since the download check (sync's eviction, recorded or not yet): never written, not even with
			// its own text, and never taken for every annotation in it deleted.
			if (!wholeHere(key, known.file.path, current) || this.#mayBePlaceholder(key, current)) throw notHere()
			if (current !== known.text && current !== known.lastWritten && !this.#behindLive(key, current)) {
				theirs = current
				// (Left as it is, but written back all the same: its modify event is this write's, merged below.)
				known.lastWritten = current
				return current
			}
			const base = this.#writeBase(key, known, current)
			if (key === mainPart) note = this.#pinsWithThreads(companion, base)
			const text = writeCompanionNote(base, note, linkpath)
			known.lastWritten = text
			return text
		})
		if (stale || this.#notes.get(key) !== known) return replaced
		if (theirs !== null) return theirs
		this.#unreadFiles.delete(key)
		known.text = written
		known.companion = note
		this.#dropUnwritten(companion, note)
		this.#announceText()
		return null
	}

	/**
	 * What a write goes into: the file as it is, unless it's behind what the store knows of the note (it holds this
	 * store's own last write, or an older text the live document held), when what the store knows has moved on
	 * without it (a change taken in live, whose file write is still to come: `#follow`). Writing into the file then
	 * took the note's other text (its comments) back to the older version.
	 */
	#writeBase(key: PartKey, known: KnownNote, current: string): string {
		if (current === known.text) return current
		return current === known.lastWritten || this.#behindLive(key, current) ? known.text : current
	}

	/**
	 * The main note's companion without the pins it would add for a thread with no lines in `text`, the note it is
	 * written over (`linelessNewPins`): the one place every pin passes on its way to disk, checked in the same turn
	 * as the write, so a thread deleted on another device just before is never given a pin of nothing.
	 * → NOTE: two devices placing and deleting one thread at the same moment can still meet in sync's merge as a
	 *   pin without lines; no writer on one device can prevent that.
	 */
	#pinsWithThreads(companion: Companion, text: string | null): Companion {
		const lineless = linelessNewPins(companion, text)
		if (!lineless.size) return companion
		console.warn(`[Oxidian] PDFs: ${lineless.size} comment pin(s) not saved into ${this.path}: their threads have no lines there`)
		return { ...companion, annotations: companion.annotations.filter((a) => !lineless.has(a.id)) }
	}

	/** Pins a save left out (`#pinsWithThreads`) leave what's shown too, so it doesn't save them again. */
	#dropUnwritten(meant: Companion, written: Companion): void {
		if (meant === written) return
		const kept = new Set(written.annotations.map((a) => a.id))
		const dropped = new Set(meant.annotations.filter((a) => !kept.has(a.id)).map((a) => a.id))
		this.#set({ ...this.companion, annotations: this.companion.annotations.filter((a) => !dropped.has(a.id)) }, null)
	}

	/**
	 * A note that arrived at a note's path before its event did: this PDF's, kept as known with its text unread,
	 * so whatever it holds is taken as a change made elsewhere when it's written. Null when there's none.
	 */
	#arrived(key: PartKey): KnownNote | null {
		const file = this.app.vault.getFileByPath(partPath(this.pdf.path, key))
		if (!file) return null
		const known: KnownNote = { file, text: '', lastWritten: null, companion: emptyCompanion() }
		this.#notes.set(key, known)
		return known
	}

	/**
	 * Device-local storage key of what this device's joins moved out of the PDF's parts (`#joined`).
	 * → NOTE: `joined2`: the first form (`oxidian-pdf-joined:`) held agreed copies only, and isn't read.
	 */
	get #joinedKey(): string {
		return `oxidian-pdf-joined2:${this.pdf.path}`
	}

	/**
	 * This device's join empties a part: what it moved into the main note is remembered on this device, as agreed and
	 * as moved (`joinedCopies`, kept across restarts for 30 days), for when another device's change brings the part
	 * back (`#returnedPart`). Nothing moved (a part emptied as its annotations were deleted), or undefined, forgets it
	 * (this device made the part again itself, or it came back).
	 */
	#joined(key: PartKey, copies: Record<string, JoinedCopy> | undefined): void {
		const record = this.#joinedRecord()
		if (copies && Object.keys(copies).length) record[key] = { at: Date.now(), copies }
		else if (!(key in record)) return
		else delete record[key]
		this.app.saveLocalStorage(this.#joinedKey, Object.keys(record).length ? record : null)
	}

	/** What `#joined` remembers, but for what's older than 30 days. */
	#joinedRecord(): Record<PartKey, { at: number; copies: Record<string, JoinedCopy> }> {
		const saved = this.app.loadLocalStorage(this.#joinedKey) as Record<PartKey, { at: number; copies: Record<string, JoinedCopy> }> | null
		const fresh = Date.now() - 30 * 24 * 60 * 60_000
		return Object.fromEntries(Object.entries(saved ?? {}).filter(([, part]) => typeof part?.at === 'number' && part.at > fresh && typeof part.copies === 'object'))
	}

	/**
	 * A part arrived from elsewhere: if it is one this device's join emptied, come back with another device's change,
	 * what the join moved is settled between the main note's copy and the part's (`settleReturnedPart`), and saved
	 * when the main note's copy stands. The record is used up by the part's next arrival, whatever brings it.
	 */
	#returnedPart(key: PartKey, theirs: Companion, result: Companion): { companion: Companion; kept: boolean } {
		const emptied = this.#joinedRecord()[key]
		const main = this.#notes.get(mainPart)?.companion
		if (key === mainPart || !emptied || !main) return { companion: result, kept: false }
		this.#joined(key, undefined)
		const { companion, settled } = settleReturnedPart(result, theirs, main, emptied.copies)
		return { companion, kept: settled }
	}

	/**
	 * This device wrote a note in a save (`#ownPartsAhead`).
	 * @param splits - whether the save moves annotations out of the main note into parts
	 */
	#wrote(key: PartKey, splits: boolean): void {
		if (key === mainPart) this.#ownPartsAhead.clear()
		else if (splits) this.#ownPartsAhead.add(key)
	}

	/**
	 * What each note is to hold for `companion`: laid out by size (`keepsSplit`), unless that would cut annotations
	 * out of the main note that a stale part (`#staleParts`) holds too: a join elsewhere whose parts' removal hasn't
	 * arrived. Within `disagreeSettleMs` of the main note's arrival it is then written in place (`layoutInPlace`);
	 * after that, laid out sized without the stale parts, so it joins rather than cuts the main note.
	 * → GOTCHA: parts that arrived after the main note (a split reaching this device) aren't stale, and the main note
	 *   is trimmed as ever. Kept in place there, an edit this device made to an annotation it held in both went to the
	 *   main note only, and the trimmed main note arriving after left the part's older copy.
	 * → GOTCHA: this device's own split lays out as ever: a main note arriving while its parts are written ahead of
	 *   its own main note (`#ownPartsAhead`) leaves them out of `#staleParts`. Marked stale, the split's own fresh
	 *   parts kept every annotation twice, and an edit went to the main note only, to be lost to the parts' copies.
	 *   Live edits to a companion in one note lay out as ever too: there are no parts.
	 */
	#layout(companion: Companion): Map<PartKey, Companion> {
		const layout = layoutCompanion(companion, keepsSplit(notesBytes(this.#notes.values()), this.#isSplit()))
		const main = this.#notes.get(mainPart)
		if (!main || !this.#staleParts.size) return layout
		const idsOf = (note: Companion | undefined) => new Set([...(note?.annotations ?? []), ...(note?.unplaced ?? [])].map((a) => a.id))
		const shown = idsOf(companion)
		const keeps = idsOf(layout.get(mainPart))
		const stale = new Set([...this.#staleParts].flatMap((key) => [...idsOf(this.#notes.get(key)?.companion)]))
		const cuts = [...idsOf(main.companion)].some((id) => shown.has(id) && !keeps.has(id) && stale.has(id))
		if (!cuts) return layout
		if (Date.now() - this.#mainArrivedAt < disagreeSettleMs) return layoutInPlace(companion, new Map([...this.#notes].map(([key, note]) => [key, note.companion])))
		// The removal isn't coming. Sized without the stale parts, the companion joins: the main note keeps what it
		// holds and takes what they alone held (the join's deletions, back), and they empty into it.
		const fresh = [...this.#notes].filter(([key]) => !this.#staleParts.has(key))
		return layoutCompanion(companion, keepsSplit(notesBytes(fresh.map(([, note]) => note)), fresh.some(([key]) => key !== mainPart)))
	}

	/** Whether a note on disk holds other annotations than the companion shown would write to it (`#layout`). */
	#behind(): boolean {
		const layout = this.#layout(this.companion)
		for (const [key, note] of layout) {
			const known = this.#notes.get(key)
			if (known ? !sameNote(known.companion, note) : !isEmptyCompanion(note)) return true
		}
		for (const [key, known] of this.#notes) if (key !== mainPart && !layout.has(key) && !isEmptyCompanion(known.companion)) return true
		return false
	}

	/**
	 * A note a save makes: the PDF's first, or a part (the companion just split, or ink reached a new range of
	 * pages). Its create event is handled after this, and finds the text written.
	 */
	async #createNote(key: PartKey, companion: Companion, linkpath: string): Promise<void> {
		// (A main note made by a save has no comments section yet: no pin it holds would have its thread.)
		const note = key === mainPart ? this.#pinsWithThreads(companion, null) : companion
		const text = writeCompanionNote(null, note, linkpath)
		const file = await this.app.vault.create(partPath(this.pdf.path, key), text)
		this.#notes.set(key, { file, text, lastWritten: text, companion: note, agreed: note })
		this.#joined(key, undefined)
		this.#dropUnwritten(companion, note)
		this.#announceText()
	}

	/**
	 * Parts the companion no longer uses (it joined, or their annotations went elsewhere): moved to the trash, or,
	 * holding text of their own (comments, the person's writing), kept with their annotations block emptied
	 * (said once). A part changed elsewhere since it was read stays as it is: its change is merged when its event
	 * arrives, and the next save empties it. One that isn't whole here is never touched. What an emptied part moved
	 * into the main note (a join) is remembered (`#joined`), for if another device's change brings it back.
	 */
	async #emptyParts(layout: ReadonlyMap<PartKey, Companion>, linkpath: string): Promise<void> {
		for (const [key, known] of [...this.#notes]) {
			if (key === mainPart || layout.has(key)) continue
			// One sync holds as a placeholder that can't come down now: waited for, so saves stop asking.
			if (!(await downloaded(known.file.path))) {
				this.#missing.add(key)
				this.status = 'waiting'
				this.#sayMissing()
				continue
			}
			const current = await this.app.vault.read(known.file)
			// (What's known of it replaced while it was read: its change is merged first, and the next save empties it.)
			if (this.#notes.get(key) !== known) continue
			if ((current !== known.text && current !== known.lastWritten) || !wholeHere(key, known.file.path, current)) continue
			const emptied = writeCompanionNote(current, { ...emptyCompanion(), header: known.companion.header }, linkpath)
			this.#joined(key, joinedCopies(known.companion, known.agreed, this.#notes.get(mainPart)?.companion ?? emptyCompanion()))
			if (!holdsOwnText(emptied)) {
				this.#notes.delete(key)
				await moveToTrash(this.app, known.file)
				continue
			}
			if (emptied !== current) {
				// (Not when what's known of the part was replaced meanwhile: its change is merged, and the next save empties it.)
				const written = await this.app.vault.process(known.file, (now) => (now === current && this.#notes.get(key) === known ? emptied : now))
				if (written === emptied && this.#notes.get(key) === known) Object.assign(known, { text: emptied, lastWritten: emptied, companion: readCompanionNote(emptied).companion })
			}
			if (!this.#saidKept.has(key)) this.#say(`“${known.file.name}” holds text of its own, so it was kept; its annotations are in the other notes of “${this.pdf.name}”.`)
			this.#saidKept.add(key)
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
		// Made before the PDF was hashed (`#stamp`): recorded with a save of its own, once it is.
		if (this.companion.header.sha256) return
		const pages = this.#pageCount()
		this.#versionKnown = this.#fingerprint().then(
			(local) => {
				this.#versionKnown = null
				if (!local || this.#closed || this.companion.header.sha256) return
				this.#recordVersion(local, pages)
				this.#pending = true
				this.#schedule()
			},
			// (Every later save tries again, and says so when it fails.)
			(error: unknown) => {
				this.#versionKnown = null
				console.error(`[Oxidian] PDFs: ${this.pdf.path} couldn’t be read to record its version`, error)
			}
		)
	}

	/** The header records the PDF the annotations are placed against (and its page labels, when read), on the first save. */
	/**
	 * The PDF's first note is about to be made: what a view kept on this device while there was none goes into its
	 * header (`withDeviceChoices`), whichever write makes it (ink, a highlight, a bookmark, a comment). The device
	 * is the same for every source of one store, so the first that keeps any is asked.
	 */
	#carryDeviceChoices(): void {
		for (const source of this.#sources) {
			if (!source.deviceChoices) continue
			const header = withDeviceChoices(this.companion.header, source.deviceChoices())
			this.companion = { ...this.companion, header }
			return
		}
	}

	/** @param whole - wait for the PDF to be hashed, however long that takes; else `firstHashWait` at most */
	async #stamp(whole: boolean): Promise<void> {
		if (this.companion.header.sha256) return
		const soon = new Promise<null>((resolve) => setTimeout(() => resolve(null), firstHashWait))
		const local = await (whole ? this.#fingerprint() : Promise.race([this.#fingerprint(), soon]))
		if (local) this.#recordVersion(local, this.#pageCount())
	}

	#pageCount(): number | undefined {
		return this.#aSource()?.pageCount()
	}

	#recordVersion(local: PdfFingerprint, pages: number | undefined): void {
		this.#sha = local.sha256
		const current = this.companion
		const header = { ...current.header, sha256: local.sha256, size: local.size, ...(pages ? { pages } : {}) }
		// (The page labels a view read meanwhile are this PDF's: kept with it, `rememberPageLabels`.)
		this.companion = { ...current, header: this.#pageLabels === undefined ? header : withPageLabels(header, this.#pageLabels) }
	}

	/** The other side of two renumberings, written to a copy beside the note (`#writeCopy`), and said. */
	async #writeConflictCopy(copy: Companion): Promise<void> {
		const path = await this.#writeCopy(copy)
		if (path) this.#say(`Pages of ${this.pdf.name} were reorganised on two devices at once. The other version of its annotations is in “${path.split('/').pop()}”.`)
	}

	/**
	 * Changes the store couldn't save as it closes (a note isn't on this device, a file stays locked): kept in a
	 * copy beside the note (`#writeCopy`) rather than lost with the store, and said through the view that is
	 * closing, the only one left to say it.
	 */
	async #keepUnsaved(source: CompanionSource): Promise<void> {
		const why = this.error ?? 'they kept changing elsewhere'
		const path = await this.#writeCopy(this.companion)
		if (!path) return source.say(`The last annotations of “${this.pdf.name}” couldn’t be saved (${why}), and were lost.`)
		source.say(`The last annotations of “${this.pdf.name}” couldn’t be saved (${why}). Everything shown when it closed is in “${path.split('/').pop()}”, beside its notes.`)
	}

	/**
	 * Writes a companion to a new note beside the PDF's (`… (conflict <time>).md`, numbered when that name is
	 * taken, so never over another copy).
	 * @returns the copy's path; null when it couldn't be written (logged)
	 */
	async #writeCopy(copy: Companion): Promise<string | null> {
		const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')
		let path = conflictCopyPath(this.path, stamp)
		for (let n = 2; this.app.vault.getFileByPath(path); n++) path = conflictCopyPath(this.path, `${stamp} ${n}`)
		try {
			const linkpath = this.app.metadataCache.fileToLinktext(this.pdf, path, false)
			await this.app.vault.create(path, writeCompanionNote(null, copy, linkpath))
			return path
		} catch (error) {
			console.error(`[Oxidian] PDFs: the copy ${path} could not be written`, error)
			return null
		}
	}

	/** Replaces the companion, each annotation as the note holds it (`asWritten`), to compare with what is read from it; and tells every listener. */
	#set(changed: Companion, origin: unknown): void {
		const companion = { ...changed, annotations: changed.annotations.map(heldAsWritten), unplaced: changed.unplaced?.map(heldAsWritten) }
		this.companion = companion
		for (const listener of this.#listeners) told(() => listener(companion, origin))
	}
}
