import { foldThreads } from '@oxidian/comments/fold'
import { serializeLine } from '@oxidian/comments/lines'
import { readLines, type Edit } from '@oxidian/comments/section'
import { newId } from '@oxidian/drawing/model'
import type { PinSpot, PlacedPin } from '../../drawings/comment-pins'
import type { DrawingCamera, DrawingComments, DrawingOverlay } from '../../drawings/session.svelte'
import { ThreadUndo } from '../../drawings/thread-undo'
import type { Annotation, CommentAnnotation, Companion } from '../../pdf/core/types'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import type { ExportComment } from '../../pdf/write/annotations'
import { anchoredThreads } from '../anchored'
import type { AnchorView, CommentHost, CommentWrite, Draft, Point, Rect } from '../host'
import type { CommentsUI } from '../index'
import { toTyped } from '../mention-text'
import { bringsBack, PinHistory } from './pdf-pin-history'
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
	*Comment* tool (Q, hidden while comments are off), Shift+C, Delete over a pin, and a layer fixed over it.

	→ KEY: the host's path is the companion note's (`CompanionStore.path`): the inbox and the panel find it by
	  that path, as a note's. It is attached under the path it had, and attached again when the view shows
	  another PDF or the note is renamed (`#follow`).
	→ KEY: pins are the PDF feature's own kind, kept by the companion store, never given to the editor; the
	  editor only says where its camera is (`view`, its pins always none) and where its Comment tool clicked
	  (`place`). Every write goes through the store's `writeComments`: unsaved annotations first, on their own,
	  then the section; a pin goes in or out only with a thread made, deleted or placed again (`write`).
	→ KEY: the gutter: the content layer is a column over the editor, beside the pages shown now (`gutterColumn`),
	  at the pages' own heights; in an embed, pins on their spots with pop-over cards (`presentation: 'pins'`).
	  Anchors on pages not shown are `offscreen`.
	→ NOTE: a pin on a shape or a highlight that is deleted stays where it was (its own `x`/`y` on its page), so
	  the thread stays anchored. Pins can't be dragged here (no `movePin`).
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
	writeComments(section: (text: string) => readonly Edit[], block?: (companion: Companion) => Companion, origin?: unknown): Promise<void>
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
	/** The editor's session: its tool and the element it outlines for a comment. */
	session(): { setTool?: ((id: string) => void) | null; commentTarget: string | null }
	/** Which side of the pages the gutter goes (the Comments setting). */
	side(): 'left' | 'right'
	/** Whether Alt was held on the Comment tool's last press (the bare page, whatever is under it). */
	bare(): boolean
	/** Asks the user to confirm (deleting a pin whose thread has messages). */
	confirm(message: string, action: string): Promise<boolean>
	/** Tells the user why something wasn't done. */
	notify(message: string): void
	/** Ids for new pins and highlights; the drawing's `newId` unless a test passes its own. */
	makeId?(): string
}

/** How far above a pin (user-space points) the view lands when a thread is revealed. */
const revealAbove = 72

/** The PDF view's comments: a `CommentHost`, and the editor's comments and overlay (see the file's notes). */
export class PdfCommentHost implements CommentHost, DrawingComments, DrawingOverlay {
	readonly kind = 'pdf' as const
	readonly presentation: 'gutter' | 'pins'

	#deps: PdfCommentsDeps
	/** The editor's overlay: the pane layer, and the content layer in pins mode. */
	#layer: HTMLElement | null = null
	/** The gutter's column in the overlay (gutter mode). */
	#column: HTMLElement | null = null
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

	constructor(deps: PdfCommentsDeps) {
		this.#deps = deps
		this.presentation = deps.embed ? 'pins' : 'gutter'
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
		if (this.presentation === 'gutter') {
			// (The notes' gutter layer: absolute, no height, taking no presses itself; placed by `#place`.)
			this.#column = el.ownerDocument.createElement('div')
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
		this.#layer = null
	}

	// ── What the view tells ──────────────────────────────────────────────────

	/** The view shows another PDF (or none, or the plugin's comments UI just came up): followed, attached anew. */
	pdfChanged(): void {
		const pdf = this.#deps.pdf()
		if (pdf !== this.#following) {
			this.#unfollow?.()
			this.#following = pdf
			this.#history.forget()
			this.#unfollow = pdf ? this.#followStore(pdf.store) : null
		}
		this.#follow()
		this.#placePins()
		this.#notify('text')
	}

	/** The pages' places changed (`pagesPlaced`): pins move with them. */
	pagesPlaced(): void {
		this.#placePins()
		this.#notify('layout')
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
		if (picking) picking(draft)
		else this.#deps.ui()?.draft(this, draft)
	}

	toggle(): void {
		this.#deps.ui()?.toggle(this)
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

	/** The editor never holds a PDF's pins (they aren't ink), so it never copies one: nothing to write. */
	copied(): void {}

	/** The editor's undo never reaches a PDF's pins (`pdf-pin-history.ts` is theirs): nothing follows it. */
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
			const screen = { x: pin.world.x * this.#camera.zoom + this.#camera.x, y: pin.world.y * this.#camera.zoom + this.#camera.y }
			const anchor: AnchorView = { thread: pin.thread, at: this.#toContent(screen), look: 'pin' }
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
		let step: { kind: 'add' | 'remove'; pin: CommentAnnotation | null; with: Annotation[] } | null = null
		let block: ((companion: Companion) => Companion) | undefined
		if (anchor?.kind === 'add') {
			const spot = spotOf(anchor.draft)
			block = (companion) => {
				let next = companion
				let on = spot.on
				const made: Annotation[] = []
				if (spot.selection) {
					const marked = commentHighlight(companion, spot.selection, this.#makeId)
					if (!marked.id) throw new Error('The text commented on is no longer highlighted')
					next = marked.companion
					on = { id: marked.id, fx: 0, fy: 0 }
					const before = new Set(companion.annotations.map((a) => a.id))
					made.push(...next.annotations.filter((a) => !before.has(a.id)))
				}
				const pin = pinAnnotation({ ...spot, on }, anchor.thread, this.#makeId(), companion.header.pageMap)
				step = { kind: 'add', pin, with: made }
				return withAnnotations(next, [pin])
			}
		} else if (anchor?.kind === 'remove') {
			block = (companion) => {
				const { companion: next, removed } = withoutPin(companion, anchor.thread)
				const pin = removed.find(isPin) ?? null
				step = { kind: 'remove', pin, with: removed.filter((a) => !isPin(a)) }
				return next
			}
		}
		// (The text the edits were worked out against: what a deleted thread's lines were.)
		let before = ''
		await store.writeComments(
			(text) => {
				before = text
				return change.section(text)
			},
			block,
			this
		)
		if (!anchor) return
		this.#threads.wrote(anchor, before)
		const made = step as { kind: 'add' | 'remove'; pin: CommentAnnotation | null; with: Annotation[] } | null
		if (made?.pin) this.#history.record({ kind: made.kind, pin: made.pin, with: made.with })
	}

	emphasize(thread: string | null, how: 'hover' | 'open'): void {
		if (how === 'hover') this.#hovered = thread
		else this.#open = thread
		const shown = this.#hovered ?? this.#open
		const pin = shown ? this.#pins.find((p) => p.thread === shown) : undefined
		this.#deps.session().commentTarget = pin?.targetKind === 'element' ? (pin.target ?? null) : null
	}

	// ── Undo (`pdf-pin-history.ts`) ─────────────────────────────────────────

	/** Ctrl/Cmd+Z: takes back the last thread made or deleted here, when it's the last change. True when it did. */
	undo(): boolean {
		return this.#travel('undo')
	}

	/** Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y: does again what `undo` took back. True when it did. */
	redo(): boolean {
		return this.#travel('redo')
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

	/** Hears the store: pins move with every change, its text is the threads', and other changes end undo. */
	#followStore(store: PdfCommentStore): () => void {
		const offChange = store.subscribe((_companion, origin) => {
			if (origin !== this) this.#history.forget()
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
	}

	#release(): void {
		this.#detach?.()
		this.#detach = null
		this.#attached = null
	}

	#notify(what: 'text' | 'layout'): void {
		for (const listener of [...this.#listeners]) listener(what)
	}

	/** Works the pins out again from the companion and the pages' places. */
	#placePins(): void {
		const pdf = this.#deps.pdf()
		this.#pins = pdf ? placePdfPins(pdf.store.companion.annotations, pdf.arrangement) : []
		this.#placeColumn()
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

	/** A point over the editor (its pixels) in the content layer's coordinates. */
	#toContent(screen: Point): Point {
		return this.#column ? { x: screen.x - this.#columnAt.x, y: screen.y } : screen
	}

	/** A page's user-space point on screen (the editor's pixels); null when the page isn't placed. */
	#pagePoint(pdf: PdfOpen, page: number, point: Point): Point | null {
		const world = userToWorld(pdf.arrangement, page, point)
		return world && { x: world.x * this.#camera.zoom + this.#camera.x, y: world.y * this.#camera.zoom + this.#camera.y }
	}

	/** Takes a step back or does it again: the pin (and its highlights) and the thread's lines together. */
	#travel(direction: 'undo' | 'redo'): boolean {
		const store = this.#deps.pdf()?.store
		if (!store || store.readOnly || !(direction === 'undo' ? this.#history.canUndo : this.#history.canRedo)) return false
		const step = direction === 'undo' ? this.#history.undo()! : this.#history.redo()!
		const back = bringsBack(step, direction)
		const thread = step.pin.thread
		const block = (companion: Companion) => (back ? withAnnotations(companion, [...step.with, step.pin]) : withoutPin(companion, thread).companion)
		// The build gate holds back the lines: the pin goes or comes alone, its thread left detached.
		if (this.#deps.ui()?.gate(this.path)) {
			store.change(block, this)
			return true
		}
		const threads = this.#threads
		const section = (text: string) => (back ? threads.putBack(text, [thread]) : threads.takeAway(text, [thread]))
		this.#writeOrReport(store.writeComments(section, block, this), direction === 'undo' ? 'Couldn’t undo the comment' : 'Couldn’t redo the comment')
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
		if (pin) this.#history.record({ kind: 'remove', pin, with: removed.filter((a) => !isPin(a)) })
	}

	/** Reports a write that failed (the UI boundary for writes the comments store doesn't make). */
	#writeOrReport(write: Promise<void>, what: string): void {
		write.catch((error: unknown) => {
			// REPORT: the pin changed; its thread's lines didn't, and the user is told why.
			console.error(`[Oxidian] PDF comments: ${what} in ${this.path}`, error)
			this.#deps.notify(`${what}: ${error instanceof Error ? error.message : String(error)}`)
		})
	}
}

/**
 * The spot a draft carries: this host's own (`place`, `commentOn`). Anything else is a defect in whoever made it.
 * @throws on a draft another host made
 */
function spotOf(draft: Draft): PdfPinSpot {
	const spot = draft.spot as Partial<PdfPinSpot> | null
	if (!spot || typeof spot.page !== 'number' || typeof spot.x !== 'number' || typeof spot.y !== 'number') throw new Error('PDF comments: a draft without a spot on a page')
	return spot as PdfPinSpot
}
