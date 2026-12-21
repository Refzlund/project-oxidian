import { foldThreads, type Thread } from '@oxidian/comments/fold'
import { parseLine, serializeLine } from '@oxidian/comments/lines'
import { applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import { newId, type CommentElement } from '@oxidian/drawing/model'
import { copiedSectionEdits } from '../../drawings/comment-host'
import type { PinSpot, PlacedPin } from '../../drawings/comment-pins'
import type { DrawingCamera, DrawingComments, DrawingOverlay } from '../../drawings/session.svelte'
import { ThreadUndo } from '../../drawings/thread-undo'
import { isCommentMark, type Annotation, type CommentAnnotation, type Companion, type HighlightAnnotation } from '../../pdf/core/types'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import type { ExportComment } from '../../pdf/write/annotations'
import { anchoredThreads } from '../anchored'
import type { AnchorView, CommentHost, CommentWrite, Draft, Point, Rect } from '../host'
import type { CommentsUI } from '../index'
import { PIN_SIZE } from '../layout'
import { toTyped } from '../mention-text'
import { bringsBack, PinHistory, type PinStep } from './pdf-pin-history'
import {
	commentHighlight,
	gutterColumn,
	isPin,
	pdfSpotAt,
	pinAnnotation,
	pinPoint,
	placePdfPins,
	screenRect,
	selectionSpot,
	pageAtWorld,
	worldToUser,
	userToWorld,
	withAnnotations,
	withoutPin,
	type PageArrangement,
	type PdfPinSpot,
	type PlacedPdfPin
} from './pdf-pins'

/*
	──────────────────────────────
	   Comments in the PDF view
	──────────────────────────────
	A PDF as a comments host (`CommentHost`, kind `pdf`, impl-plan §1): pins on the pages (`pdf-pins.ts`), the
	threads in the companion note's comments section, the shared gutter beside the pages. One object is also what
	the drawing editor over the pages takes as its comments and its overlay (`DrawingComments`,
	`DrawingOverlay`), given to it through the PDF view's extension API (`register-pdf.ts`): the editor's own
	*Comment* tool (Q, hidden while comments are off), Shift+C, Delete over a pin, undo through its history, and
	a layer fixed over it.

	→ KEY: the host's path is the companion note's (`CompanionStore.path`): the inbox and the panel find it by
	  that path, as a note's. It is attached under the path it had, and attached again when the view shows
	  another PDF or the note is renamed (`#follow`).
	→ KEY: pins are the PDF feature's own kind, kept by the companion store; the editor says where its camera is
	  (`view`) and where its Comment tool clicked (`place`). A thread made writes its LINES first and its pin
	  after; a thread deleted takes its pin out first and its lines after (`write`, `#travel`). Whatever fails
	  on this device then leaves a thread without a pin (detached: the panel places it again), never a pin
	  without a thread, which nothing would show and nothing could delete. The store checks it once more as it
	  writes (`linelessNewPins`), against the note as it is on disk then.
	→ NOTE: two devices at once (one placing a detached thread again, the other deleting it) can still meet in
	  sync's merge as a pin without lines: each saved a consistent note. No writer on one device closes that.
	→ KEY: the gutter: the content layer is a column over the editor, beside the pages shown now (`gutterColumn`),
	  at the pages' own heights; in an embed, pins on their spots with pop-over cards (`presentation: 'pins'`).
	  Anchors on pages not shown are `offscreen`. In the gutter the spot is marked on the page as well: a pin, and
	  the commented text tinted (`#drawMarks`), drawn by this layer alone (`isCommentMark`).
	→ KEY: deleting what a pin is on takes the pin away too (its thread is left detached), and bringing that back
	  (the editor's undo) brings the pin back (`#followTargets`).
	→ NOTE: pins can't be dragged here (no `movePin`).
*/

/** The PDF open in the view, as the host uses it. */
export interface PdfOpen {
	store: PdfCommentStore
	arrangement: PageArrangement
}

/** What the host uses of a PDF's companion store (`pdf/store/companion-store.svelte.ts`). */
export interface PdfCommentStore {
	readonly companion: Companion
	/** The companion note's path. */
	readonly path: string
	/** Changes are refused (the note waits for its PDF, or isn't all on this device). */
	readonly readOnly: boolean
	readonly notesMissing: boolean
	/** The main note's text as the store knows it: what its comments section holds. */
	readonly noteText: string
	onNoteText(changed: () => void): () => void
	subscribe(listener: (companion: Companion, origin: unknown) => void): () => void
	change(edit: (companion: Companion) => Companion, origin?: unknown): boolean
	/** Section edits as their own save (unsaved annotations saved first); throws and writes nothing when refused. */
	writeComments(section: (text: string) => readonly Edit[]): Promise<void>
	/** A change saved now; throws when refused or not saved (the change then stays, unsaved). */
	saveChange(edit: (companion: Companion) => Companion, origin?: unknown): Promise<void>
}

/** What the host needs from the PDF view showing it. */
export interface PdfCommentsDeps {
	/** The shared comments UI (`plugin.comments`); null while it isn't set up yet (the plugin starting). */
	ui(): CommentsUI | null
	/** What the pane is remembered by: the view's leaf, or an embed's editor. */
	owner(): object
	/** The PDF open now; null while none is. */
	pdf(): PdfOpen | null
	/** An embed edited in place: pins on their spots rather than a gutter. */
	embed: boolean
	/** Moves the view to a page, and to a user-space height on it. */
	goTo(page: number, top?: number): void
	/** The editor's session: its tool, the element it outlines for a comment, and the count its undo buttons follow. */
	session(): { setTool?: ((id: string) => void) | null; commentTarget: string | null; hostSteps: number }
	/** Which side of the pages the gutter goes (the Comments setting). */
	side(): 'left' | 'right'
	/** Whether Alt was held on the Comment tool's last press (the bare page, whatever is under it). */
	bare(): boolean
	/** Whether a key now goes to something being typed in (a reply box): undo is then the text's, not the pins'. */
	typing(): boolean
	/** Asks the user to confirm (deleting a pin whose thread has messages). */
	confirm(message: string, action: string): Promise<boolean>
	/** Tells the user why something wasn't done. */
	notify(message: string): void
	/** Opens the comments panel (`openCommentsPanel`), for the editor's *Add comment* button; absent in tests. */
	openPanel?(): void
	/** Ids for new pins and highlights; the drawing's `newId` unless a test passes its own. */
	makeId?(): string
}

/** How far above a pin (user-space points) the view lands when a thread is revealed. */
const revealAbove = 72

/** The PDF view's comments: a `CommentHost`, and the editor's comments and overlay (see the file's notes). */
export class PdfCommentHost implements CommentHost, DrawingComments, DrawingOverlay {
	readonly kind = 'pdf' as const
	readonly presentation: 'gutter' | 'pins'
	/** The editor never holds a PDF's pins: a paste or duplicate hands them over (`copied`). */
	readonly ownPins = true

	#deps: PdfCommentsDeps
	/** The editor's overlay: the pane layer, and the content layer in pins mode. */
	#layer: HTMLElement | null = null
	/** The gutter's column in the overlay (gutter mode). */
	#column: HTMLElement | null = null
	/** What marks the spots on the pages: pins (gutter mode) and the commented text's tint. */
	#marks: HTMLElement | null = null
	#columnAt = { x: 0, width: 0 }
	#camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	#pins: PlacedPdfPin[] = []
	#listeners = new Set<(what: 'text' | 'layout') => void>()
	/** The path the UI is attached under now, or null while it isn't. */
	#attached: string | null = null
	#detach: (() => void) | null = null
	/** The PDF whose store this host follows now, and what stops following it. */
	#following: PdfOpen | null = null
	#unfollow: (() => void) | null = null
	#hovered: string | null = null
	#open: string | null = null
	/** "Place again" waiting for the Comment tool's next click. */
	#picking: ((draft: Draft | null) => void) | null = null
	#history = new PinHistory()
	/** The threads made or deleted here, whose lines follow their pins through undo. */
	#threads = new ThreadUndo()
	/** The ids of the companion's annotations, placed or not, as last seen: which targets went, and came back. */
	#present = new Set<string>()
	/** Pins (and their highlights) taken away because what they were on went, by that target's id. */
	#orphaned = new Map<string, Annotation[]>()
	/** A pin a link asked for (`#id=`), opened once it is shown. */
	#wanted: string | null = null
	/** The threads as folded from the note's text last read, and that text. */
	#folded: { text: string; byId: Map<string, Thread> } = { text: '', byId: new Map() }

	constructor(deps: PdfCommentsDeps) {
		this.#deps = deps
		this.presentation = deps.embed ? 'pins' : 'gutter'
	}

	/** Opens the comments panel: the editor's *Add comment* button, right-clicked (`DrawingComments.openPanel`). */
	openPanel(): void {
		this.#deps.openPanel?.()
	}

	/** The path the store knows this host by while attached; the companion note's path now otherwise. */
	get path(): string {
		return this.#attached ?? this.#deps.pdf()?.store.path ?? ''
	}

	get layers(): { content: HTMLElement; pane: HTMLElement } {
		if (!this.#layer) throw new Error('PDF comments: the layer is asked for before the editor mounted it')
		return { content: this.#column ?? this.#layer, pane: this.#layer }
	}

	// ── The overlay (`DrawingOverlay`) ──────────────────────────────────────

	mount(el: HTMLElement): void {
		this.#layer = el
		const doc = el.ownerDocument
		this.#marks = doc.createElement('div')
		this.#marks.className = 'oxidian-comments-pdf-marks'
		el.appendChild(this.#marks)
		if (this.presentation === 'gutter') {
			// (The notes' gutter layer: absolute, no height, taking no presses itself; placed by `#placeColumn`.)
			this.#column = doc.createElement('div')
			this.#column.className = 'oxidian-comments-note-layer oxidian-comments-pdf-gutter'
			el.appendChild(this.#column)
		}
		this.pdfChanged()
	}

	unmount(): void {
		this.#release()
		this.#unfollow?.()
		this.#unfollow = null
		this.#following = null
		this.#picking?.(null)
		this.#picking = null
		this.#column?.remove()
		this.#column = null
		this.#marks?.remove()
		this.#marks = null
		this.#layer = null
	}

	// ── What the view tells ──────────────────────────────────────────────────

	/** The view shows another PDF (or none, or the plugin's comments UI just came up): followed, attached anew. */
	pdfChanged(): void {
		const pdf = this.#deps.pdf()
		if (pdf !== this.#following) {
			this.#unfollow?.()
			this.#following = pdf
			// (Steps and taken-away pins are the PDF's that was shown: never written into another PDF's note.)
			this.#forgetSteps()
			this.#orphaned.clear()
			this.#present = new Set(pdf ? idsOf(pdf.store.companion) : [])
			this.#unfollow = pdf ? this.#followStore(pdf.store) : null
		}
		this.#follow()
		this.#placePins()
		this.#notify('text')
	}

	/** The pages' places changed (`pagesPlaced`), or the settings: pins move with them. */
	pagesPlaced(): void {
		this.#placePins()
		this.#notify('layout')
	}

	/** A link asked for an annotation by id (`#id=`): when it is a pin, its card opens (now, or once it is shown). */
	openTarget(id: string): void {
		this.#wanted = id
		this.#openWanted()
	}

	// ── What the editor tells (`DrawingComments`) ───────────────────────────

	view(_pins: readonly PlacedPin[], camera: DrawingCamera): void {
		this.#camera = camera
		this.#follow()
		this.#placeColumn()
		this.#notify('layout')
	}

	place(spot: PinSpot, screen: Point): void {
		const pdf = this.#deps.pdf()
		if (!pdf) return
		const at = pdfSpotAt(pdf.store.companion.annotations, pdf.arrangement, { x: spot.x, y: spot.y }, spot.on, this.#deps.bare())
		if (!at) {
			this.#deps.notify('A comment goes on a page.')
			return
		}
		const draft: Draft = { at: this.#toContent(screen), spot: at }
		const picking = this.#picking
		this.#picking = null
		// (Placed, the tool goes back to Select, as in a drawing: the next press would otherwise start another thread,
		// whose box takes the keys.)
		this.#deps.session().setTool?.('select')
		if (picking) picking(draft)
		else this.#deps.ui()?.draft(this, draft)
	}

	toggle(): void {
		this.#deps.ui()?.toggle(this)
		this.#drawMarks()
	}

	deleteHovered(): boolean {
		const thread = this.#hovered
		if (!thread || !this.#pins.some((pin) => pin.thread === thread)) return false
		void this.#deletePin(thread)
		return true
	}

	anchored(): ReadonlySet<string> {
		return anchoredThreads(this.text())
	}

	linesOf(threads: readonly string[]): string[] {
		const wanted = new Set(threads)
		return readLines(this.text())
			.filter((line) => wanted.has(line.type === 'thread' ? line.id : line.thread))
			.map(serializeLine)
	}

	writable(): boolean {
		return (this.cannotWrite() ?? this.#deps.ui()?.gate(this.path) ?? null) === null
	}

	/**
	 * A paste or a duplicate brought pins (a drawing's pinned shapes): their threads' lines are written first
	 * (`copiedSectionEdits`, as a drawing's host does), then the pins, which the editor handed over instead of
	 * holding (`ownPins`), each on its copied shape's page. A pin whose save fails is taken back: its thread is
	 * left detached, never the pin alone. The editor's paste is gated already (`writable`).
	 */
	copied(copy: { threads: ReadonlyMap<string, string>; kept: ReadonlySet<string>; lines?: readonly string[]; pins?: readonly CommentElement[] }): void {
		const pdf = this.#deps.pdf()
		if (!pdf) return
		const store = pdf.store
		const source = copy.lines ? copy.lines.flatMap((raw) => parseLine(raw) ?? []) : readLines(this.text())
		const pins = (copy.pins ?? []).flatMap((el) => this.#storedPin(pdf, el) ?? [])
		const write = async () => {
			await store.writeComments((text) => copiedSectionEdits(text, source, copy.threads, copy.kept))
			const threads = this.#threadsById()
			const carried = pins.filter((pin) => threads.has(pin.thread))
			if (!carried.length) return
			const ids = new Set(carried.map((pin) => pin.id))
			try {
				await store.saveChange((companion) => withAnnotations(companion, carried), this)
			} catch (error) {
				// RECOVER: the pins are taken back; their threads, copied already, are left detached.
				store.change((companion) => ({ ...companion, annotations: companion.annotations.filter((a) => !ids.has(a.id)) }), this)
				throw new Error(`the comments were copied, but their pins couldn’t be placed (Place again, in the comments panel): ${error instanceof Error ? error.message : String(error)}`, { cause: error })
			}
		}
		this.#writeOrReport(write(), "Couldn't copy the comments of what was pasted")
	}

	/** The editor's undo never reaches a PDF's pins: they are never its elements (`ownPins`). Nothing follows it. */
	travelled(): void {}

	// ── The selection pop-up's *Comment* ─────────────────────────────────────

	/** Opens a new thread's card on selected text (or the highlight clicked); its highlight is made when it's sent. */
	commentOn(selection: PdfTextSelection): void {
		const pdf = this.#deps.pdf()
		const spot = selectionSpot(selection)
		if (!pdf || !spot) return
		const page = this.#pagePoint(pdf, spot.page, { x: spot.x, y: spot.y })
		if (!page) return
		this.#deps.ui()?.draft(this, { at: this.#toContent(page), spot })
	}

	// ── The comments host (`CommentHost`) ───────────────────────────────────

	contentToPane(p: Point): Point {
		return this.#column ? { x: p.x + this.#columnAt.x, y: p.y } : p
	}

	visible(): Rect {
		return { x: 0, y: 0, w: this.#layer?.clientWidth ?? 0, h: this.#layer?.clientHeight ?? 0 }
	}

	contentWidth(): number {
		return this.#column ? this.#columnAt.width : (this.#layer?.clientWidth ?? 0)
	}

	text(): string {
		return this.#deps.pdf()?.store.noteText ?? ''
	}

	anchors(): readonly AnchorView[] {
		return this.#pins.map((pin): AnchorView => {
			if (!pin.world) return { thread: pin.thread, at: { x: 0, y: 0 }, look: 'pin', offscreen: true }
			const anchor: AnchorView = { thread: pin.thread, at: this.#toContent(this.#screen(pin.world)), look: 'pin' }
			if (pin.box) {
				const box = screenRect(pin.box, this.#camera)
				const at = this.#toContent(box)
				anchor.box = { x: at.x, y: at.y, w: box.w, h: box.h }
			}
			return anchor
		})
	}

	subscribe(changed: (what: 'text' | 'layout') => void): () => void {
		this.#listeners.add(changed)
		return () => this.#listeners.delete(changed)
	}

	async reveal(thread: string): Promise<boolean> {
		const pin = this.#pins.find((p) => p.thread === thread && p.world)
		if (!pin) return false
		this.#deps.goTo(pin.page, pin.point.y + revealAbove)
		return true
	}

	pick(): Promise<Draft | null> {
		this.#picking?.(null)
		this.#deps.session().setTool?.('comment')
		return new Promise((resolve) => (this.#picking = resolve))
	}

	cannotWrite(): string | null {
		const store = this.#deps.pdf()?.store
		if (!store) return 'This PDF isn’t open.'
		if (!store.readOnly) return null
		return store.notesMissing ? 'Some of this PDF’s notes aren’t on this device yet.' : 'This PDF’s annotations can’t be changed now: they wait for the PDF they belong to.'
	}

	async write(change: CommentWrite): Promise<void> {
		const reason = this.cannotWrite()
		if (reason) throw new Error(reason)
		const store = this.#deps.pdf()!.store
		const anchor = change.anchor
		if (!anchor) return store.writeComments(change.section)
		// (The text the section's edits were worked out against: what a deleted thread's lines were.)
		let before = ''
		const section = (text: string) => {
			before = text
			return change.section(text)
		}
		if (anchor.kind === 'add') {
			// Worked out first, so a refusal (the text commented on isn't there any more) writes nothing at all.
			const step = this.#pinFor(store.companion, spotOf(anchor.draft), anchor.thread)
			const block = (companion: Companion) => withAnnotations(companion, [...step.with, step.pin])
			// The lines first: if the pin isn't saved after them, the thread is left detached, never the pin alone.
			await store.writeComments(section)
			this.#threads.wrote(anchor, before)
			try {
				await store.saveChange(block, this)
			} catch (error) {
				// RECOVER: the pin is taken back, so it is never saved later without the thread it was refused with.
				// The thread IS saved: the write succeeded, detached (resolving closes the draft, so sending again
				// can't make it twice), and the person is told where it is.
				// (Refused when the note just left this device: the pin then waits, unsaved, and goes out with the note
				// once it's back, where its lines already are. Said so, rather than "Place again".)
				const takenBack = store.change((companion) => withoutPin(companion, anchor.thread).companion, this)
				const why = error instanceof Error ? error.message : String(error)
				console.error(`[Oxidian] PDF comments: a comment's pin couldn't be saved in ${this.path}`, error)
				this.#deps.notify(
					takenBack
						? `Comment saved; its pin couldn’t be placed (${why}). It is under Detached in the comments panel: Place again.`
						: `Comment saved; its pin will be saved once this PDF’s notes are back on this device (${why}).`
				)
				return
			}
			this.#record(step)
			return
		}
		let removed: Annotation[] = []
		const take = (companion: Companion) => {
			const result = withoutPin(companion, anchor.thread)
			removed = result.removed
			return result.companion
		}
		// The pin first: if the lines aren't taken after it, they stay, detached, and the pin comes back.
		try {
			await store.saveChange(take, this)
			await store.writeComments(section)
		} catch (error) {
			// RECOVER: the pin goes back to its thread, whose lines are still there.
			if (removed.length) store.change((companion) => withAnnotations(companion, removed), this)
			throw error
		}
		this.#threads.wrote(anchor, before)
		const pin = removed.find(isPin)
		if (pin) this.#record({ kind: 'remove', pin, with: removed.filter((a) => !isPin(a)) })
	}

	emphasize(thread: string | null, how: 'hover' | 'open'): void {
		if (how === 'hover') this.#hovered = thread
		else this.#open = thread
		const shown = this.#hovered ?? this.#open
		const pin = shown ? this.#pins.find((p) => p.thread === shown) : undefined
		this.#deps.session().commentTarget = pin?.targetKind === 'element' ? (pin.target ?? null) : null
		this.#drawMarks()
	}

	// ── Undo (`pdf-pin-history.ts`), asked first by the editor's history ─────

	/** Takes back the last thread made or deleted here, when it's the last change. True when it did (or refused). */
	undo(): boolean {
		return this.#travel('undo')
	}

	/** Does again what `undo` took back. True when it did (or refused). */
	redo(): boolean {
		return this.#travel('redo')
	}

	canUndo(): boolean {
		void this.#deps.session().hostSteps
		return this.#history.canUndo
	}

	canRedo(): boolean {
		void this.#deps.session().hostSteps
		return this.#history.canRedo
	}

	// ── Saving a copy ────────────────────────────────────────────────────────

	/**
	 * The threads on the PDF's pages as *Save a copy* writes them (`/Text` annotations, replies by `/IRT`): one per
	 * pin whose thread has messages, at the pin's spot, its first message the note and the rest its replies.
	 */
	exported(): ExportComment[] {
		const pdf = this.#deps.pdf()
		if (!pdf) return []
		const ui = this.#deps.ui()
		const threads = new Map(foldThreads(readLines(pdf.store.noteText)).map((thread) => [thread.id, thread]))
		const annotations = pdf.store.companion.annotations
		const byId = new Map(annotations.filter((a) => !a.unplaced).map((a) => [a.id, a]))
		const out: ExportComment[] = []
		for (const pin of annotations) {
			if (!isPin(pin) || pin.unplaced) continue
			const thread = threads.get(pin.thread)
			const [first, ...rest] = thread?.messages ?? []
			if (!thread || !first) continue
			const { page, point } = pinPoint(pin, byId)
			const comment: ExportComment = { id: thread.id, page, at: point, text: toTyped(first.text).text, time: first.at, author: first.name, resolved: thread.resolved }
			if (rest.length) comment.replies = rest.map((message) => ({ text: toTyped(message.text).text, time: message.at, author: message.name }))
			const color = ui?.authorColor(thread.by, thread.name)
			if (color && /^#[0-9a-f]{6}$/i.test(color)) comment.color = color
			out.push(comment)
		}
		return out
	}

	// ── Inside ───────────────────────────────────────────────────────────────

	#makeId = () => this.#deps.makeId?.() ?? newId()

	/** A new thread's pin on its spot, with the highlights with no colour a comment on text makes. */
	#pinFor(companion: Companion, spot: PdfPinSpot, thread: string): PinStep {
		let on = spot.on
		const made: Annotation[] = []
		if (spot.selection) {
			const marked = commentHighlight(companion, spot.selection, this.#makeId, thread)
			if (!marked.id) throw new Error('The text commented on is no longer highlighted')
			on = { id: marked.id, fx: 0, fy: 0 }
			const before = new Set(companion.annotations.map((a) => a.id))
			made.push(...marked.companion.annotations.filter((a) => !before.has(a.id)))
		}
		return { kind: 'add', pin: pinAnnotation({ ...spot, on }, thread, this.#makeId(), companion.header.pageMap), with: made }
	}

	/**
	 * A pin the editor handed over (world coordinates, `on` naming a copied shape) as the PDF stores it: on its
	 * shape's page (stamped by the view as it was made, else the page under it), in that page's user space.
	 */
	#storedPin(pdf: PdfOpen, el: CommentElement): CommentAnnotation | null {
		const { page: stamped, map: stampedMap } = el as { page?: unknown; map?: unknown }
		const page = typeof stamped === 'number' ? stamped : pageAtWorld(pdf.arrangement, el)
		const point = page === null ? null : worldToUser(pdf.arrangement, page, el)
		if (page === null || !point) return null
		const map = typeof stampedMap === 'number' ? stampedMap : pdf.store.companion.header.pageMap
		return pinAnnotation({ page, x: point.x, y: point.y, on: el.on }, el.thread, el.id, map)
	}

	/**
	 * The thread whose commented text is under a world point, when its comment is shown (a pin, lines, not
	 * resolved): a click there opens its card, rather than the highlight pop-up of a highlight nobody sees.
	 */
	commentAt(world: Point): string | null {
		const pdf = this.#deps.pdf()
		const ui = this.#deps.ui()
		if (!pdf || !ui || !this.#attached || !ui.shown(this)) return null
		const page = pageAtWorld(pdf.arrangement, world)
		const point = page === null ? null : worldToUser(pdf.arrangement, page, world)
		if (page === null || !point) return null
		const threads = this.#threadsById()
		for (const pin of this.#pins) {
			const thread = threads.get(pin.thread)
			if (!thread || thread.resolved || !pin.world) continue
			const marks = pdf.store.companion.annotations.filter((a) => isCommentMark(a) && !a.unplaced && a.page === page && ((a as HighlightAnnotation).comment === thread.id || a.id === pin.target))
			const inside = marks.some((mark) => (mark as HighlightAnnotation).quads.some(([l, b, r, t]) => point.x >= l && point.x <= r && point.y >= b && point.y <= t))
			if (inside) return thread.id
		}
		return null
	}

	/** A click on commented text: opens its comment's card. True when there was one. */
	clickComment(world: Point): boolean {
		const thread = this.commentAt(world)
		if (!thread) return false
		this.#deps.ui()?.open(this, thread)
		return true
	}

	/** A thread made or deleted here: a step of undo, and the editor's buttons told. */
	#record(step: PinStep): void {
		this.#history.record(step)
		this.#deps.session().hostSteps++
	}

	#forgetSteps(): void {
		if (!this.#history.canUndo && !this.#history.canRedo) return
		this.#history.forget()
		this.#deps.session().hostSteps++
	}

	/** Hears the store: pins move with every change, its text is the threads', and other changes end undo. */
	#followStore(store: PdfCommentStore): () => void {
		const offChange = store.subscribe((_companion, origin) => {
			if (origin !== this) {
				this.#forgetSteps()
				// (After every listener has heard this change: changing the companion inside one would leave the
				// listeners after it with the change before.)
				queueMicrotask(() => this.#followTargets(store))
			}
			this.#follow()
			this.#placePins()
			this.#notify('layout')
		})
		const offText = store.onNoteText(() => {
			this.#follow()
			this.#notify('text')
		})
		return () => {
			offChange()
			offText()
		}
	}

	/**
	 * What a pin is on went (a shape deleted, a highlight removed): the pin goes too, its thread left detached.
	 * It came back (the editor's undo): the pin comes back on it.
	 */
	#followTargets(store: PdfCommentStore): void {
		if (this.#deps.pdf()?.store !== store || store.readOnly) return
		const present = new Set(idsOf(store.companion))
		const threads = this.#threadsById()
		const back: Annotation[] = []
		for (const [target, pins] of this.#orphaned) {
			if (!present.has(target)) continue
			this.#orphaned.delete(target)
			// Only for a thread that still has lines: one deleted meanwhile (here, or on another device) stays gone.
			if (pins.some((a) => isPin(a) && threads.has(a.thread))) back.push(...pins)
		}
		const gone = store.companion.annotations.filter((a): a is CommentAnnotation => isPin(a) && !!a.on && !present.has(a.on.id) && this.#present.has(a.on.id))
		this.#present = present
		if (!gone.length && !back.length) return
		store.change((companion) => {
			let next = back.length ? withAnnotations(companion, back) : companion
			for (const pin of gone) {
				const result = withoutPin(next, pin.thread)
				this.#orphaned.set(pin.on!.id, result.removed)
				next = result.companion
			}
			return next
		}, this)
		this.#present = new Set(idsOf(store.companion))
	}

	/**
	 * Keeps the UI attached under the companion note's path now: attached once the layer, the UI and a PDF are
	 * there, and attached again when the path changes (another PDF, a rename).
	 */
	#follow(): void {
		const ui = this.#deps.ui()
		const path = this.#deps.pdf()?.store.path ?? ''
		if (!this.#layer || !ui || path === this.#attached) return
		// (Detached under the path it was attached by, which `path` still answers until it's let go.)
		this.#release()
		if (!path) return
		this.#attached = path
		this.#detach = ui.attach(this, this.#deps.owner())
		this.#openWanted()
	}

	#release(): void {
		this.#detach?.()
		this.#detach = null
		this.#attached = null
	}

	/** Opens the card of the pin a link asked for, once the UI is attached and the pin is known. */
	#openWanted(): void {
		const id = this.#wanted
		const ui = this.#deps.ui()
		const annotations = this.#deps.pdf()?.store.companion.annotations
		if (!id || !ui || !this.#attached || !annotations) return
		const pin = annotations.find((a) => a.id === id)
		if (!pin) return
		this.#wanted = null
		if (!isPin(pin)) return
		if (!ui.shown(this)) ui.toggle(this)
		ui.open(this, pin.thread)
	}

	#notify(what: 'text' | 'layout'): void {
		for (const listener of [...this.#listeners]) listener(what)
		this.#drawMarks()
	}

	/** Works the pins out again from the companion and the pages' places. */
	#placePins(): void {
		const pdf = this.#deps.pdf()
		this.#pins = pdf ? placePdfPins(pdf.store.companion.annotations, pdf.arrangement) : []
		this.#placeColumn()
		this.#openWanted()
	}

	/** Puts the gutter's column beside the pages shown now. */
	#placeColumn(): void {
		const column = this.#column
		const pdf = this.#deps.pdf()
		if (!column || !this.#layer || !pdf) return
		const at = gutterColumn(pdf.arrangement.slots, this.#camera, { w: this.#layer.clientWidth, h: this.#layer.clientHeight }, this.#deps.side())
		if (at.x === this.#columnAt.x && at.width === this.#columnAt.width) return
		this.#columnAt = at
		column.style.left = `${at.x}px`
		column.style.width = `${at.width}px`
	}

	/** The threads as the note's text holds them now (folded once per text). */
	#threadsById(): Map<string, Thread> {
		const text = this.text()
		if (text !== this.#folded.text) this.#folded = { text, byId: new Map(foldThreads(readLines(text)).map((thread) => [thread.id, thread])) }
		return this.#folded.byId
	}

	/**
	 * Marks the spots on the pages, under the cards: each shown thread's pin (in the gutter: in an embed the pins
	 * mode draws its own) and the text it is on, if a comment made it a highlight with no colour, tinted (deeper
	 * while hovered, full while open). Nothing while comments aren't shown in this pane; a resolved thread has
	 * neither, unless its card is open.
	 */
	#drawMarks(): void {
		const marks = this.#marks
		if (!marks) return
		const ui = this.#deps.ui()
		const pdf = this.#deps.pdf()
		if (!ui || !pdf || !this.#attached || !ui.shown(this)) return void marks.replaceChildren()
		const doc = marks.ownerDocument
		const threads = this.#threadsById()
		const drawn: HTMLElement[] = []
		const annotations = pdf.store.companion.annotations
		for (const pin of this.#pins) {
			const thread = threads.get(pin.thread)
			if (!thread || !pin.world || (thread.resolved && this.#open !== thread.id)) continue
			const state = this.#open === thread.id ? 'is-open' : this.#hovered === thread.id ? 'is-hover' : ''
			const color = ui.authorColor(thread.by, thread.name)
			for (const mark of annotations) {
				if (!isCommentMark(mark) || mark.unplaced || ((mark as HighlightAnnotation).comment !== thread.id && mark.id !== pin.target)) continue
				for (const quad of (mark as HighlightAnnotation).quads) {
					const box = this.#screenQuad(pdf, mark.page, quad)
					if (!box) continue
					const tint = doc.createElement('div')
					tint.className = ['oxidian-comments-pdf-tint', state].filter(Boolean).join(' ')
					Object.assign(tint.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` })
					tint.style.setProperty('--oxidian-comments-author', color)
					drawn.push(tint)
				}
			}
			if (this.presentation !== 'gutter') continue
			const at = this.#screen(pin.world)
			const button = doc.createElement('button')
			button.className = ['oxidian-comments-pin', state === 'is-open' ? 'is-active' : ''].filter(Boolean).join(' ')
			button.textContent = Array.from(thread.name.trim())[0]?.toLocaleUpperCase() ?? '?'
			button.setAttribute('aria-label', `Comment by ${thread.name}`)
			Object.assign(button.style, { left: `${at.x}px`, top: `${at.y - PIN_SIZE}px` })
			button.style.setProperty('--oxidian-comments-author', color)
			button.addEventListener('click', () => ui.open(this, thread.id))
			button.addEventListener('pointerenter', () => ui.hover(this, thread.id))
			button.addEventListener('pointerleave', () => ui.hover(this, null))
			drawn.push(button)
		}
		marks.replaceChildren(...drawn)
	}

	/** A line of a mark (user space) on screen, in the editor's pixels; null when its page isn't placed. */
	#screenQuad(pdf: PdfOpen, page: number, [left, bottom, right, top]: readonly number[]): Rect | null {
		const a = userToWorld(pdf.arrangement, page, { x: left, y: bottom })
		const b = userToWorld(pdf.arrangement, page, { x: right, y: top })
		if (!a || !b) return null
		const p = this.#screen({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) })
		return { x: p.x, y: p.y, w: Math.abs(b.x - a.x) * this.#camera.zoom, h: Math.abs(b.y - a.y) * this.#camera.zoom }
	}

	/** A world point on screen (the editor's pixels). */
	#screen(world: Point): Point {
		return { x: world.x * this.#camera.zoom + this.#camera.x, y: world.y * this.#camera.zoom + this.#camera.y }
	}

	/** A point over the editor (its pixels) in the content layer's coordinates. */
	#toContent(screen: Point): Point {
		return this.#column ? { x: screen.x - this.#columnAt.x, y: screen.y } : screen
	}

	/** A page's user-space point on screen (the editor's pixels); null when the page isn't placed. */
	#pagePoint(pdf: PdfOpen, page: number, point: Point): Point | null {
		const world = userToWorld(pdf.arrangement, page, point)
		return world && this.#screen(world)
	}

	/**
	 * Takes a step back or does it again: the pin (and its highlights) and the thread's lines together, in the
	 * order that never leaves a pin without its thread (see the file's notes). Refused, with a word, while the
	 * build gate holds back the lines: the pin never moves alone.
	 */
	#travel(direction: 'undo' | 'redo'): boolean {
		const store = this.#deps.pdf()?.store
		if (this.#deps.typing() || !store || store.readOnly || !(direction === 'undo' ? this.#history.canUndo : this.#history.canRedo)) return false
		const gate = this.#deps.ui()?.gate(this.path)
		if (gate) {
			this.#deps.notify(`The comment can’t be ${direction === 'undo' ? 'undone' : 'redone'} now: ${gate}`)
			return true
		}
		const step = direction === 'undo' ? this.#history.undo()! : this.#history.redo()!
		this.#deps.session().hostSteps++
		const thread = step.pin.thread
		const threads = this.#threads
		const travel = bringsBack(step, direction)
			? (async () => {
					// (Checked against the text the lines were put back into: the store's own copy may lag a change
					// made elsewhere until its event comes.)
					let seen = ''
					await store.writeComments((text) => {
						const edits = threads.putBack(text, [thread])
						seen = applyEdits(text, edits)
						return edits
					})
					// (A thread whose lines are gone, deleted elsewhere and not this host's to put back, gets no pin.)
					if (!foldThreads(readLines(seen)).some((t) => t.id === thread)) throw new Error('its thread is gone, so its pin wasn’t brought back')
					try {
						await store.saveChange((companion) => withAnnotations(companion, [...step.with, step.pin]), this)
					} catch (error) {
						store.change((companion) => withoutPin(companion, thread).companion, this)
						throw error
					}
				})()
			: (async () => {
					let removed: Annotation[] = []
					try {
						await store.saveChange((companion) => {
							const result = withoutPin(companion, thread)
							removed = result.removed
							return result.companion
						}, this)
						await store.writeComments((text) => threads.takeAway(text, [thread]))
					} catch (error) {
						if (removed.length) store.change((companion) => withAnnotations(companion, removed), this)
						throw error
					}
				})()
		this.#writeOrReport(travel, direction === 'undo' ? 'Couldn’t undo the comment' : 'Couldn’t redo the comment')
		return true
	}

	/** Deletes a thread's pin alone (its lines stay: the thread is left detached), asking first when it has messages. */
	async #deletePin(thread: string): Promise<void> {
		const messages = readLines(this.text()).filter((line) => line.type === 'message' && line.thread === thread).length
		if (messages && !(await this.#deps.confirm(`Delete this comment’s pin? Its thread (${messages} ${messages === 1 ? 'message' : 'messages'}) stays in the comments panel, under Detached.`, 'Delete pin'))) return
		const store = this.#deps.pdf()?.store
		if (!store) return
		let removed: Annotation[] = []
		const accepted = store.change((companion) => {
			const result = withoutPin(companion, thread)
			removed = result.removed
			return result.companion
		}, this)
		if (!accepted) return this.#deps.notify(this.cannotWrite() ?? 'The pin couldn’t be deleted.')
		// (Its lines stay with the thread from now on, whatever undo does: only the pin comes back.)
		this.#threads.release([thread])
		const pin = removed.find(isPin)
		if (pin) this.#record({ kind: 'remove', pin, with: removed.filter((a) => !isPin(a)) })
	}

	/** Reports a write that failed (the UI boundary for writes the comments store doesn't make). */
	#writeOrReport(write: Promise<void>, what: string): void {
		write.catch((error: unknown) => {
			// REPORT: nothing of it stayed half-written (see `#travel`, `copied`); the user is told why.
			console.error(`[Oxidian] PDF comments: ${what} in ${this.path}`, error)
			this.#deps.notify(`${what}: ${error instanceof Error ? error.message : String(error)}`)
		})
	}
}

/** The ids of a companion's annotations, placed or not. */
const idsOf = (companion: Companion) => [...companion.annotations, ...(companion.unplaced ?? [])].map((a) => a.id)

/**
 * The spot a draft carries: this host's own (`place`, `commentOn`). Anything else is a defect in whoever made it.
 * @throws on a draft another host made
 */
function spotOf(draft: Draft): PdfPinSpot {
	const spot = draft.spot as Partial<PdfPinSpot> | null
	if (!spot || typeof spot.page !== 'number' || typeof spot.x !== 'number' || typeof spot.y !== 'number') throw new Error('PDF comments: a draft without a spot on a page')
	return spot as PdfPinSpot
}
