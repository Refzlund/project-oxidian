/*
	──────────────────────────────
	    The sheet's comments host
	──────────────────────────────
	A spreadsheet as a place comments live (`comments/host.ts`): pins and whole-cell triangles over the
	cells of the tab shown, threads in the note's comments section, written through the sheet view's own
	save path (`SheetView.writeComments`). The grid connects itself (`connect`, `mountContent`) once it is
	drawn; until then there is nothing to anchor to.

	→ KEY: the content layer sits in the grid's sizer, over the cells and under the frozen panes, as the
	  floating charts do, so pins scroll natively. Anchors use the grid's own rectangles (`GridView.rectOf`),
	  which read the live `Axis` sizes: resizing a row or column moves the pins with it.
	→ KEY: the anchors read the session's and the grid's runes, so a pane reading them (in a `$derived`) follows
	  cell edits, tabs, resizes and scrolling without any event; `'text'` events say the note's text changed.
	→ KEY: the UI is attached under the path of the note shown, only once one is (the view opens before
	  Obsidian has read its note), and attached again under the new path when the view shows another note
	  or its note is renamed (`showIn`, `textChanged`): the store knows a host by the path it attached with.
	→ GOTCHA: copies of comments (paste, duplicating a tab) need their thread lines written too. `copyThread`
	  answers at once with the new id, so the cells can carry it, and writes the lines a moment later, all
	  copies of one change in one save. It refuses (null: the copy goes without the comment) when comments
	  can't be written, since a cell naming a thread with no lines would show nothing.
*/

import { newId } from '@oxidian/comments/lines'
import { appendLines, readLines, type Edit } from '@oxidian/comments/section'
import type { CommentsUI } from '../comments/index'
import { ThreadUndo } from '../drawings/thread-undo'
import type { AnchorView, CommentHost, CommentWrite, Draft, Point, Rect } from '../comments/host'
import { formatCell, type CellPosition } from './address'
import { anchorsOn, cellOfThread, copyThreadLines, placeIn, pointOf, withoutThread, withThreadOn, type CellSpot } from './comment-cells'
import type { GridView } from './grid-view.svelte'
import type { Spreadsheet } from './model'
import type { SheetSession } from './session.svelte'

/** What the grid and the sheet's commands ask of the comments (`SheetHost.comments`). */
export interface CellCommenting {
	/** Makes a copied comment's new thread (see the GOTCHA above). */
	copyThread(thread: string): string | null
	/**
	 * Opens a new thread's card on a cell (or, during "Place again", places the thread there).
	 * @param inCell - the point picked, from the cell's (its merge's) top-left corner; null for the whole cell
	 */
	commentAt(at: CellPosition, inCell: Point | null): void
	/** The toolbar's button: hides or shows comments in this pane. */
	toggle(): void
	/** The "Add comment" button's right-click (or long-press): opens the comments panel. */
	openPanel(): void
	/** Whether this pane shows comments now. Reactive. */
	shown(): boolean
	/** The grid is drawn: anchors follow its layout. Returns the disconnect. */
	connect(grid: GridView): () => void
	/** Puts the content layer into the grid's sizer (a Svelte attachment). */
	mountContent(el: HTMLElement): () => void
	/** "Place again" is waiting for a cell to be picked (the Comment tool is armed for it). */
	readonly picking: boolean
	/** Escape while picking: "Place again" is cancelled. */
	cancelPick(): void
	/**
	 * An undo or redo took the anchors of the threads `gone` off the cells and put back those of `back`: their
	 * lines follow where this host made or deleted them (`drawings/thread-undo.ts`).
	 */
	travelled(gone: readonly string[], back: readonly string[]): void
	/** An edit (not an undo or redo, nor this host's own write) took these threads' anchors off the cells. */
	anchorsTaken(threads: readonly string[]): void
	/** Whether any thread's lines follow its anchor here now: only then must the two above be told. */
	readonly following: boolean
}

/** A write the sheet view applies (`SheetView.writeComments`). */
export interface SheetCommentWrite {
	/** Section edits, worked out against the note's text at the moment they are applied. */
	section(text: string): readonly Edit[]
	/** The anchor's change to the cells, saved together with the section edits (a thread created or deleted). */
	cells?: (spreadsheet: Spreadsheet) => Spreadsheet
	/** The thread `cells` makes or deletes (a block in a note writes both as one undo step of the note). */
	anchor?: { kind: 'add' | 'remove'; thread: string }
}

/** What the host needs from the sheet view. */
export interface SheetCommentsDeps {
	ui: CommentsUI
	session: SheetSession
	/** The content layer (put into the grid's sizer) and the pane layer (over the view's content). */
	layers: { content: HTMLElement; pane: HTMLElement }
	/** The note's path now (follows renames); '' while no note is shown (nothing is attached then). */
	path(): string
	/** The note's text now. */
	text(): string
	/** Why the note can't take comments now (not open, its block unclosed), or null. */
	cannotWrite(): string | null
	write(change: SheetCommentWrite): Promise<void>
	/** Tells the user why something wasn't done (Obsidian's `Notice`). */
	notify?(message: string): void
	/** Opens the comments panel (`openCommentsPanel`). */
	openPanel(): void
	/** Ids for copied threads; `newId` unless a test passes its own. */
	makeId?: () => string
	/** Runs `task` soon after the current change (a microtask unless a test passes its own). */
	later?: (task: () => void) => void
}

/** The draft of a new comment on a cell: where to place it. */
interface SheetDraft extends Draft {
	readonly spot: CellSpot
}

/** A spreadsheet view's comments host. */
export class SheetComments implements CommentHost, CellCommenting {
	readonly kind = 'sheet'
	readonly presentation = 'pins'
	readonly layers: { content: HTMLElement; pane: HTMLElement }
	#deps: SheetCommentsDeps
	#grid: GridView | null = null
	#listeners = new Set<(what: 'text' | 'layout') => void>()
	/** "Place again" waiting for a pick. */
	#pick: ((draft: Draft | null) => void) | null = null
	/** The threads made or deleted here, whose lines follow their anchors through undo and redo. */
	#undo = new ThreadUndo()
	/** Copies asked for since the last write of copies: each new thread with the thread it copies. */
	#copies: { from: string; to: string }[] = []
	/** The thread ids in the note's text, read once per text. */
	#threadIds: { text: string; ids: Set<string> } | null = null
	/** Who the UI is attached for (`showIn`), and the path it is attached under now (null: not attached). */
	#owner: object | null = null
	#attached: string | null = null
	#detach: (() => void) | null = null

	constructor(deps: SheetCommentsDeps) {
		this.#deps = deps
		this.layers = deps.layers
	}

	/** The path the store knows this host by while attached (`#follow`); the note's path now otherwise. */
	get path(): string {
		return this.#attached ?? this.#deps.path()
	}

	/**
	 * @description Shows comments for `owner` (the view's leaf, an embed's or block's component): the UI is
	 *   attached under the note's path once there is one, and again whenever it changes (`textChanged`).
	 * @returns what stops it, detaching the UI
	 */
	showIn(owner: object): () => void {
		this.#owner = owner
		this.#follow()
		return () => {
			this.#owner = null
			this.#release()
		}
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

	/** Keeps the UI attached under the path of the note shown now (see `showIn`). */
	#follow(): void {
		const path = this.#deps.path()
		if (!this.#owner || path === this.#attached) return
		// (Detached under the path it was attached by, which `path` still answers until it's let go.)
		this.#release()
		if (!path) return
		this.#attached = path
		this.#detach = this.#deps.ui.attach(this, this.#owner)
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

	get #session(): SheetSession {
		return this.#deps.session
	}

	/*
		──────────────────────────────
		       The host contract
		──────────────────────────────
	*/

	text(): string {
		return this.#deps.text()
	}

	anchors(): readonly AnchorView[] {
		const grid = this.#grid
		if (!grid) return []
		const session = this.#session
		return anchorsOn(session.spreadsheet.cells, session.sheetId, (at) => this.#rectOf(grid, at))
	}

	/** The cell's rectangle (its merge's), in content coordinates. */
	#rectOf(grid: GridView, at: CellPosition): Rect {
		const merge = grid.layout.mergeAt.get(`${at.row},${at.col}`)
		const rect = grid.rectOf(merge ?? { start: at, end: at })
		return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
	}

	contentToPane(p: Point): Point {
		const grid = this.#grid
		const scroller = grid?.scroller
		if (!grid || !scroller) return p
		const box = scroller.getBoundingClientRect()
		const pane = this.layers.pane.getBoundingClientRect()
		return { x: p.x - grid.scroll.left + box.left - pane.left, y: p.y - grid.scroll.top + box.top - pane.top }
	}

	visible(): Rect {
		const pane = this.layers.pane
		return { x: 0, y: 0, w: pane.clientWidth, h: pane.clientHeight }
	}

	subscribe(changed: (what: 'text' | 'layout') => void): () => void {
		this.#listeners.add(changed)
		return () => this.#listeners.delete(changed)
	}

	/** The note's text changed (read, saved, or changed elsewhere), or the note did (another one shown, or renamed). */
	textChanged(): void {
		// (Before the text is heard: the store would read the new note's text into the old path's threads.)
		this.#follow()
		for (const listener of [...this.#listeners]) listener('text')
	}

	/** The grid scrolled, resized or re-laid out. */
	layoutChanged(): void {
		for (const listener of [...this.#listeners]) listener('layout')
	}

	async reveal(thread: string): Promise<boolean> {
		const grid = this.#grid
		const found = cellOfThread(this.#session.spreadsheet, thread)
		if (!grid || !found) return false
		const session = this.#session
		if (session.sheetId !== found.sheet) session.showSheet(found.sheet)
		const rect = this.#rectOf(grid, found.at)
		if (rect.w <= 0 || rect.h <= 0) return false
		grid.reveal(found.at)
		return true
	}

	pick(): Promise<Draft | null> {
		this.#pick?.(null)
		this.#session.commentTool = true
		return new Promise((resolve) => (this.#pick = resolve))
	}

	get picking(): boolean {
		return this.#pick !== null
	}

	cancelPick(): void {
		const pick = this.#pick
		this.#pick = null
		this.#session.commentTool = false
		pick?.(null)
	}

	cannotWrite(): string | null {
		return this.#deps.cannotWrite()
	}

	async write(change: CommentWrite): Promise<void> {
		const anchor = change.anchor
		let cells: ((spreadsheet: Spreadsheet) => Spreadsheet) | undefined
		if (anchor?.kind === 'add') {
			const spot = (anchor.draft as SheetDraft).spot
			cells = (spreadsheet) => withThreadOn(withoutThread(spreadsheet, anchor.thread), spot, anchor.thread)
		} else if (anchor?.kind === 'remove') {
			cells = (spreadsheet) => withoutThread(spreadsheet, anchor.thread)
		}
		// (The text the edits were worked out against: what a deleted thread's lines were.)
		let before = ''
		const section = (text: string) => {
			before = text
			return change.section(text)
		}
		await this.#deps.write({ section, cells, anchor: anchor && { kind: anchor.kind, thread: anchor.thread } })
		if (anchor) this.#undo.wrote(anchor, before)
	}

	get following(): boolean {
		return this.#undo.any
	}

	anchorsTaken(threads: readonly string[]): void {
		this.#undo.release(threads)
	}

	travelled(gone: readonly string[], back: readonly string[]): void {
		if (!this.#undo.follows([...gone, ...back])) return
		// (Refused by the note or the build gate: the thread is left detached, as when its cell is cleared.)
		if (this.cannotWrite() ?? this.#deps.ui.gate(this.path)) return
		const undo = this.#undo
		if (gone.length) void this.#writeOrReport({ section: (text) => undo.takeAway(text, gone) }, "Couldn't take away the undone comment's thread")
		if (back.length) void this.#writeOrReport({ section: (text) => undo.putBack(text, back) }, "Couldn't bring back the comment's thread")
	}

	/*
		──────────────────────────────
		   The grid's and commands' side
		──────────────────────────────
	*/

	connect(grid: GridView): () => void {
		this.#grid = grid
		this.layoutChanged()
		return () => {
			if (this.#grid === grid) this.#grid = null
		}
	}

	mountContent = (el: HTMLElement): (() => void) => {
		el.append(this.layers.content)
		return () => this.layers.content.remove()
	}

	commentAt(at: CellPosition, inCell: Point | null): void {
		const grid = this.#grid
		if (!grid) return
		const merge = grid.layout.mergeAt.get(`${at.row},${at.col}`)
		const cell = merge?.start ?? at
		const rect = this.#rectOf(grid, cell)
		const spot: CellSpot = { sheet: this.#session.sheetId, cell: formatCell(cell) }
		if (inCell) Object.assign(spot, placeIn(rect, { x: rect.x + inCell.x, y: rect.y + inCell.y }))
		const draft: SheetDraft = { at: pointOf(rect, spot), spot }

		this.#session.commentTool = false
		const pick = this.#pick
		this.#pick = null
		if (pick) pick(draft)
		else this.#deps.ui.draft(this, draft)
	}

	toggle(): void {
		this.#deps.ui.toggle(this)
	}

	openPanel(): void {
		this.#deps.openPanel()
	}

	shown(): boolean {
		return this.#deps.ui.shown(this)
	}

	copyThread(thread: string): string | null {
		if (this.cannotWrite() ?? this.#deps.ui.gate(this.path)) return null
		if (!this.#threadsInText().has(thread)) return null
		const to = (this.#deps.makeId ?? newId)()
		this.#copies.push({ from: thread, to })
		if (this.#copies.length === 1) (this.#deps.later ?? queueMicrotask)(() => void this.#writeCopies())
		return to
	}

	/** The ids of the threads whose lines the note holds. */
	#threadsInText(): Set<string> {
		const text = this.text()
		if (this.#threadIds?.text !== text) this.#threadIds = { text, ids: new Set(readLines(text).flatMap((line) => (line.type === 'thread' ? [line.id] : []))) }
		return this.#threadIds.ids
	}

	/** Writes the lines of every copy asked for since the last time, in one save. */
	async #writeCopies(): Promise<void> {
		const copies = this.#copies.splice(0)
		if (!copies.length) return
		const section = (text: string): Edit[] => {
			const lines = readLines(text)
			const added = copies.flatMap(({ from, to }) => copyThreadLines(lines, from, to, this.#deps.makeId))
			return added.length ? [appendLines(text, added)] : []
		}
		// (The pasted cells keep the new ids; their threads show nothing until the lines are written.)
		await this.#writeOrReport({ section }, "Couldn't copy the comments of what was pasted")
	}

	/** Writes `change`, reporting a failure (the UI boundary for writes the comments store doesn't make). */
	async #writeOrReport(change: SheetCommentWrite, what: string): Promise<void> {
		try {
			await this.#deps.write(change)
		} catch (error) {
			// REPORT: logged, and the user is told why.
			console.error(`[Oxidian] Spreadsheet: ${what} in ${this.path}`, error)
			this.#deps.notify?.(`${what}: ${error instanceof Error ? error.message : String(error)}`)
		}
	}
}
