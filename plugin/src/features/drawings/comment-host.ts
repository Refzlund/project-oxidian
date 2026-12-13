import { duplicateThreads } from '@oxidian/comments/duplicate'
import { parseLine, serializeLine, type CommentLine } from '@oxidian/comments/lines'
import { appendLines, readLines, type Edit } from '@oxidian/comments/section'
import type { AnchorView, CommentHost, CommentWrite, Draft, Point, Rect } from '../comments/host'
import type { CommentsUI } from '../comments/index'
import { anchoredThreads } from '../comments/anchored'
import { pinFor, type PinSpot, type PlacedPin } from './comment-pins'
import { ThreadUndo } from './thread-undo'
import { newId } from './model'
import type { DrawingCamera, DrawingComments, DrawingOverlay, DrawingSession } from './session.svelte'

/*
	──────────────────────────────
	   Comments in a drawing (U6)
	──────────────────────────────
	A drawing as a comments host (`CommentHost`, impl-plan §3 "Drawing view"): pins over the editor, in the
	layer it gives a host above the canvas (`DrawingHost.overlay`), and the Comment tool, Shift+C and copies
	of pins (`DrawingHost.comments`). One object is all three, so the view, an embed or a block hands it to
	its `DrawingHost` twice and to nothing else.

	→ KEY: the layer is fixed to the editor's box, so `layers.content` and `layers.pane` are the same div and
	  `contentToPane` is the identity; an anchor is its pin's world point through the camera:
	  `screen = world * zoom + (camera.x, camera.y)`.
	→ KEY: the UI is attached under the path of the file shown, only once one is (a view attaches its layer
	  before Obsidian has read its file), and attached again under the new path when the view shows another
	  file or its file is renamed (`#follow`): the store knows a host by the path it had when it attached.
	→ KEY: every write goes through the place's own save path (`CommentWriter`): the view's `#serial` queue,
	  an embed's note, a block's note. A pin is added or taken away through the editor (`DrawingSession.pins`),
	  so it is one undo step like any edit; the thread's lines are not in the editor's undo, but follow the pin
	  of a thread made or deleted here through it (`travelled`, `thread-undo.ts`).
*/

/** How a place that shows a drawing writes its comments (`DrawingView.writeComments`, the inline hosts). */
export interface CommentWriter {
	/** The text of the file holding the comments section, as this place has it now. */
	text(): string
	/** Why comments can't be written here now (an unclosed block), or null. */
	cannotWrite(): string | null
	/**
	 * Applies section edits, worked out against the text as it is when they're applied. `block`, when given,
	 * changes the drawing first (a pin added or taken away) and goes out with the section edits; otherwise
	 * unsaved drawing changes are saved first, on their own. `anchor` says which thread `block` makes or
	 * deletes (a block in a note writes both as one undo step of the note).
	 * @throws when the write is refused or fails; nothing of it is written then
	 */
	write(section: (text: string) => readonly Edit[], block?: () => void, anchor?: { kind: 'add' | 'remove'; thread: string }): Promise<void>
	/**
	 * Calls `changed` whenever `text()` changed (an edit, a save, a change from elsewhere), and when the file
	 * holding the comments did (another one shown, or renamed: `DrawingCommentsDeps.path`). Returns the unsubscribe.
	 */
	onText(changed: () => void): () => void
}

/** What a drawing's comments need from the place showing it. */
export interface DrawingCommentsDeps {
	/** The shared comments UI (`plugin.comments`). */
	ui: CommentsUI
	/** What the pane is remembered by: the view's leaf, or an embed's `Component`. */
	owner: object
	/** The file whose comments section holds the threads; '' while none is shown (nothing is attached then). */
	path(): string
	writer: CommentWriter
	/** The editor's session (made after the host it's given to, so asked for when needed). */
	session(): DrawingSession
	/** Asks the user to confirm (deleting a pin whose thread has messages). */
	confirm(message: string, action: string): Promise<boolean>
	/** Tells the user why something wasn't done. */
	notify(message: string): void
	/** Ids for new pins; the drawing's `newId` unless a test passes its own. */
	makeId?(): string
	/** Opens the comments panel (`openCommentsPanel`). */
	openPanel(): void
}

/** How near the edge (CSS px) a revealed pin may be and still count as in view. */
const revealMargin = 40

/**
 * @description Copies threads' lines under the thread ids a paste or duplicate already gave their pins
 *   (`copiesWithPins`), each line under a new id of its own (`duplicateThreads`).
 * @param lines - where the threads' lines are read from (this file's, or the clipboard's)
 * @param threads - old thread id → the new one its copied pin has
 */
export function copiedThreadLines(lines: readonly CommentLine[], threads: ReadonlyMap<string, string>): CommentLine[] {
	const copied = duplicateThreads(lines, threads.keys())
	const wanted = new Map([...copied.ids].map(([old, made]) => [made, threads.get(old)!]))
	return copied.lines.map((line) => (line.type === 'thread' ? { ...line, id: wanted.get(line.id)! } : { ...line, thread: wanted.get(line.thread)! }))
}

/** The thread a comment line belongs to. */
const threadOf = (line: CommentLine) => (line.type === 'thread' ? line.id : line.thread)

/**
 * @description The edits a duplicate or paste of pins needs in the comments section: the lines of threads moved
 *   as they are, where this file lacks them (a cut pasted from another file), and copies under new ids of the
 *   copied ones. Empty when nothing is missing.
 * @param source - the old threads' lines (the clipboard's, or this file's own)
 */
export function copiedSectionEdits(text: string, source: readonly CommentLine[], threads: ReadonlyMap<string, string>, kept: ReadonlySet<string>): Edit[] {
	const present = new Set(readLines(text).map((line) => line.id))
	const add: CommentLine[] = source.filter((line) => kept.has(threadOf(line)) && !present.has(line.id))
	add.push(...copiedThreadLines(source, threads))
	return add.length ? [appendLines(text, add)] : []
}

/** A drawing's comments: a `CommentHost` for the shared UI, and the overlay and comments a `DrawingHost` takes. */
export class DrawingCommentHost implements CommentHost, DrawingComments, DrawingOverlay {
	readonly kind = 'drawing' as const
	readonly presentation = 'pins' as const

	#deps: DrawingCommentsDeps
	#layer: HTMLElement | null = null
	#detach: (() => void) | null = null
	/** The path the UI is attached under now (`#follow`), or null while it isn't. */
	#attached: string | null = null
	#stopText: (() => void) | null = null
	#listeners = new Set<(what: 'text' | 'layout') => void>()
	#pins: readonly PlacedPin[] = []
	#camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	#hovered: string | null = null
	#open: string | null = null
	/** "Place again" waiting for the Comment tool's next click. */
	#picking: ((draft: Draft | null) => void) | null = null
	/** The threads made or deleted here, whose lines follow their pins through undo and redo. */
	#undo = new ThreadUndo()
	/** The threads with a pin, as last viewed. */
	#pinned = new Set<string>()
	/** Threads whose pins an undo, a redo or this host's own write is taking away (seen in the next `view`). */
	#expected = new Set<string>()

	constructor(deps: DrawingCommentsDeps) {
		this.#deps = deps
	}

	/** The path the store knows this host by while attached (`#follow`); the file's path now otherwise. */
	get path(): string {
		return this.#attached ?? this.#deps.path()
	}

	get layers(): { content: HTMLElement; pane: HTMLElement } {
		if (!this.#layer) throw new Error('Drawing comments: the layer is asked for before the editor mounted it')
		return { content: this.#layer, pane: this.#layer }
	}

	// ── The overlay (`DrawingOverlay`): the comments UI is attached while the editor shows it ──────

	mount(el: HTMLElement): void {
		this.#layer = el
		this.#stopText = this.#deps.writer.onText(() => {
			// (Before the text is heard: the store would read the new file's text into the old path's threads.)
			this.#follow()
			this.#notify('text')
		})
		this.#follow()
	}

	unmount(): void {
		this.#release()
		this.#stopText?.()
		this.#stopText = null
		this.#picking?.(null)
		this.#picking = null
		this.#layer = null
	}

	// ── What the editor tells (`DrawingComments`) ──────────────────────────────

	view(pins: readonly PlacedPin[], camera: DrawingCamera): void {
		this.#followPins(pins)
		this.#pins = pins
		this.#camera = camera
		this.#notify('layout')
	}

	place(spot: PinSpot, screen: Point): void {
		const draft: Draft = { at: screen, spot }
		const picking = this.#picking
		this.#picking = null
		// (Placed, the tool goes back to Select, so the next click selects rather than starting another thread.)
		this.#deps.session().setTool?.('select')
		if (picking) picking(draft)
		else this.#deps.ui.draft(this, draft)
	}

	toggle(): void {
		this.#deps.ui.toggle(this)
	}

	openPanel(): void {
		this.#deps.openPanel()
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
			.filter((line) => wanted.has(threadOf(line)))
			.map(serializeLine)
	}

	writable(): boolean {
		return (this.#deps.writer.cannotWrite() ?? this.#deps.ui.gate(this.path)) === null
	}

	copied(copy: { threads: ReadonlyMap<string, string>; kept: ReadonlySet<string>; lines?: readonly string[] }): void {
		const source = copy.lines ? copy.lines.flatMap((raw) => parseLine(raw) ?? []) : readLines(this.text())
		const gate = this.#deps.ui.gate(this.path)
		if (gate) {
			this.#deps.notify(`The pasted comments weren't copied: ${gate}`)
			return
		}
		this.#writeOrReport(this.#deps.writer.write((text) => copiedSectionEdits(text, source, copy.threads, copy.kept)), "Couldn't copy the comments of what was pasted")
	}

	travelled(gone: readonly string[], back: readonly string[]): void {
		for (const thread of gone) this.#expected.add(thread)
		if (!this.#undo.follows([...gone, ...back])) return
		// (Refused by the note or the build gate: the thread is left detached, as a pin deleted alone leaves it.)
		if (this.#deps.writer.cannotWrite() ?? this.#deps.ui.gate(this.path)) return
		const undo = this.#undo
		if (gone.length) this.#writeOrReport(this.#deps.writer.write((text) => undo.takeAway(text, gone)), "Couldn't take away the undone comment's thread")
		if (back.length) this.#writeOrReport(this.#deps.writer.write((text) => undo.putBack(text, back)), "Couldn't bring back the comment's thread")
	}

	// ── The comments host (`CommentHost`) ───────────────────────────────────────

	contentToPane(p: Point): Point {
		return p
	}

	visible(): Rect {
		return { x: 0, y: 0, w: this.#layer?.clientWidth ?? 0, h: this.#layer?.clientHeight ?? 0 }
	}

	text(): string {
		return this.#deps.writer.text()
	}

	anchors(): readonly AnchorView[] {
		const ordered = [...this.#pins].sort((a, b) => a.world.y - b.world.y || a.world.x - b.world.x)
		return ordered.map((pin): AnchorView => {
			const anchor: AnchorView = { thread: pin.thread, at: this.#screen(pin.world), look: 'pin' }
			if (pin.box) anchor.box = this.#screenRect(pin.box)
			if (pin.hidden) anchor.offscreen = true
			return anchor
		})
	}

	subscribe(changed: (what: 'text' | 'layout') => void): () => void {
		this.#listeners.add(changed)
		return () => this.#listeners.delete(changed)
	}

	async reveal(thread: string): Promise<boolean> {
		const pin = this.#pins.find((p) => p.thread === thread && !p.hidden)
		if (!pin) return false
		const at = this.#screen(pin.world)
		const { w, h } = this.visible()
		const inView = at.x >= revealMargin && at.y >= revealMargin && at.x <= w - revealMargin && at.y <= h - revealMargin
		if (!inView) {
			const zoom = this.#camera.zoom
			this.#deps.session().setCamera?.({ zoom, x: w / 2 - pin.world.x * zoom, y: h / 2 - pin.world.y * zoom })
		}
		return true
	}

	pick(): Promise<Draft | null> {
		this.#picking?.(null)
		this.#deps.session().setTool?.('comment')
		return new Promise((resolve) => (this.#picking = resolve))
	}

	cannotWrite(): string | null {
		return this.#deps.writer.cannotWrite()
	}

	async write(change: CommentWrite): Promise<void> {
		const reason = this.cannotWrite()
		if (reason) throw new Error(reason)
		const anchor = change.anchor
		const pins = anchor ? this.#deps.session().pins : null
		if (anchor && !pins) throw new Error('Open the drawing for editing to place comments in it')
		const block =
			anchor && pins
				? () => {
						if (anchor.kind === 'add') return pins.add(pinFor(spotOf(anchor.draft), anchor.thread, this.#makeId()))
						// (Its own taking away: the thread's lines still follow the pin, `#followPins`.)
						this.#expected.add(anchor.thread)
						pins.remove(anchor.thread)
					}
				: undefined
		// (The text the edits were worked out against: what a deleted thread's lines were.)
		let before = ''
		const section = (text: string) => {
			before = text
			return change.section(text)
		}
		await this.#deps.writer.write(section, block, anchor && { kind: anchor.kind, thread: anchor.thread })
		if (anchor) this.#undo.wrote(anchor, before)
	}

	emphasize(thread: string | null, how: 'hover' | 'open'): void {
		if (how === 'hover') this.#hovered = thread
		else this.#open = thread
		const shown = this.#hovered ?? this.#open
		this.#deps.session().commentTarget = (shown && this.#pins.find((pin) => pin.thread === shown)?.target) || null
	}

	movePin(thread: string, at: Point): void {
		const pins = this.#deps.session().pins
		if (!pins) return
		pins.move(thread, pins.spotAt(at, false))
	}

	// ── Inside ───────────────────────────────────────────────────────────────────

	#makeId = () => this.#deps.makeId?.() ?? newId()

	/**
	 * Pins gone since the last view that no undo, redo or own write was taking away (a pin deleted alone, gone
	 * with its shape, cut): their threads stay detached from now on, whatever undo does (`ThreadUndo.release`).
	 */
	#followPins(pins: readonly PlacedPin[]): void {
		const now = new Set(pins.map((pin) => pin.thread))
		const released = [...this.#pinned].filter((thread) => !now.has(thread) && !this.#expected.has(thread))
		if (released.length) this.#undo.release(released)
		this.#pinned = now
		// (Seen now, or overtaken by later changes: either way nothing is still on its way.)
		this.#expected.clear()
	}

	/** A thread whose card opens to reply once the UI is attached (`openToReply` before it is). */
	#replyOnAttach: string | null = null

	/**
	 * @description Opens a thread's card with its reply box focused: now when the UI is attached, else as soon as
	 *   it is (a block drawn anew after its comment, before its editor has mounted).
	 */
	openToReply(thread: string): void {
		if (this.#attached) this.#deps.ui.reply(this, thread)
		else this.#replyOnAttach = thread
	}

	/**
	 * Keeps the UI attached under the path of the file shown now: attached once there is one, and detached
	 * and attached again when it changes (another file in the view, or a rename).
	 */
	#follow(): void {
		const path = this.#deps.path()
		if (!this.#layer || path === this.#attached) return
		// (Detached under the path it was attached by, which `path` still answers until it's let go.)
		this.#release()
		if (!path) return
		this.#attached = path
		this.#detach = this.#deps.ui.attach(this, this.#deps.owner)
		const thread = this.#replyOnAttach
		this.#replyOnAttach = null
		if (thread) this.#deps.ui.reply(this, thread)
	}

	/** Detaches the UI, if attached. */
	#release(): void {
		this.#detach?.()
		this.#detach = null
		this.#attached = null
	}

	#notify(what: 'text' | 'layout'): void {
		for (const listener of [...this.#listeners]) listener(what)
	}

	#screen(world: Point): Point {
		const { x, y, zoom } = this.#camera
		return { x: world.x * zoom + x, y: world.y * zoom + y }
	}

	#screenRect(box: Rect): Rect {
		const { zoom } = this.#camera
		const at = this.#screen(box)
		return { x: at.x, y: at.y, w: box.w * zoom, h: box.h * zoom }
	}

	/** Deletes a thread's pin (not its lines: the thread is left detached), asking first when it has messages. */
	async #deletePin(thread: string): Promise<void> {
		const messages = readLines(this.text()).filter((line) => line.type === 'message' && line.thread === thread).length
		if (messages && !(await this.#deps.confirm(`Delete this comment's pin? Its thread (${messages} ${messages === 1 ? 'message' : 'messages'}) stays in the comments panel, under Detached.`, 'Delete pin'))) return
		this.#deps.session().pins?.remove(thread)
	}

	/** Reports a write that failed (the UI boundary for writes the comments store doesn't make). */
	#writeOrReport(write: Promise<void>, what: string): void {
		write.catch((error: unknown) => {
			// REPORT: the pins were copied; their threads' lines weren't, and the user is told why.
			console.error(`[Oxidian] Drawing comments: ${what} in ${this.path}`, error)
			this.#deps.notify(`${what}: ${error instanceof Error ? error.message : String(error)}`)
		})
	}
}

/**
 * The spot a draft carries: this host's own (`place`). Anything else is a defect in whoever made the draft.
 * @throws on a draft another host made
 */
function spotOf(draft: Draft): PinSpot {
	const spot = draft.spot as Partial<PinSpot> | null
	if (!spot || typeof spot.x !== 'number' || typeof spot.y !== 'number') throw new Error('Drawing comments: a draft without a spot in the drawing')
	return spot as PinSpot
}
