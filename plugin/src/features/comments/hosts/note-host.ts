import { isolateHistory } from '@codemirror/commands'
import { ChangeSet, RangeSetBuilder, StateEffect, StateField, type ChangeSpec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { foldThreads } from '@oxidian/comments/fold'
import { findSections, newSectionEdit, readLines } from '@oxidian/comments/section'
import type { CommentsSettings } from '../../../settings/settings'
import { commentThreadAction, type CommentThreadAction } from '../../formatting/format-bar'
import { commentsEvent } from '../../formatting/format-section'
import { noteTail } from '../../formatting/section-state'
import type { TextEdit } from '../../sync/editor-binding'
import type { AnchorView, CommentHost, CommentWrite, Draft, Point, Rect } from '../host'
import { sectionBeforePaste } from './note-clipboard'
import { commentsWriteGate, noteStateRefusal } from './note-refusal'
import { anchorField, anchorInsertions, anchorRemovals, commentRefusal, commentSpecs, commentsPresent, type AnchorMap } from './note-anchor'

/*
	──────────────────────────────
	   The Live Preview host
	──────────────────────────────
	A note's editor as a comments host (impl-plan §1, §3): its anchors from the `<oc-…>` tags, the gutter as an
	overlay in the editor's scroller, the highlight on commented text, and the one place comments are written
	into a note's editor (`writeToEditor`, used by the Reading view host too).

	→ KEY: adding (or deleting) a thread is ONE undo step: the tags and the section lines go in one
	  transaction, isolated in CodeMirror's history, with Yjs's capture ended before and after. Replies,
	  resolves, reopens and edits never enter undo (`NoteHostPorts.writeUntracked`).
	→ GOTCHA: a Draft's spot is the selection when the card opened; it is mapped through every edit made while
	  the first message is typed, so the tags land on the same words.
*/

/** What a note host needs from the plugin: settings, the build gate, author colours and how to write. */
export interface NoteHostPorts {
	settings(): CommentsSettings
	/** The build gate's reason not to write into `path` now, or null. */
	gate(path: string): string | null
	/** An author's colour (the starter's underline). */
	color(by: string, name: string): string
	/** Writes edits that stay out of undo: `EditorBindings.writeUntracked`, or `writeUntrackedTo(view, null, …)`. */
	writeUntracked(view: EditorView, edits: readonly TextEdit[]): void
	/** Ends Yjs's current undo step for the note (when sync binds it). */
	startUndoStep(view: EditorView): void
	/** Tells the person something (Obsidian's `Notice`). */
	tell(message: string): void
}

/** A note host's spot for a new thread: the selected text, kept current through edits until it's written. */
export interface NoteSpot {
	from: number
	to: number
}

/** The note spot a draft carries, or null for a draft from another kind of host. */
const spotOf = (draft: Draft): NoteSpot | null => {
	const spot = draft.spot as Partial<NoteSpot> | null
	return spot && typeof spot.from === 'number' && typeof spot.to === 'number' ? (spot as NoteSpot) : null
}

/** Space between the text and the gutter column, and between the column and the pane's edge. */
const COLUMN_GAP = 24
const EDGE_GAP = 8

/*
	──────────────────────────────
	   Highlight state
	──────────────────────────────
*/

/** What the highlight needs of each thread: who started it, and whether it's resolved. */
interface ThreadLook {
	by: string
	name: string
	resolved: boolean
}

const looksOf = (text: string): ReadonlyMap<string, ThreadLook> =>
	new Map(foldThreads(readLines(text)).map((thread) => [thread.id, { by: thread.by, name: thread.name, resolved: thread.resolved }]))

/** A note without comments has no looks: one map, so nothing that compares it redraws. */
const NO_LOOKS: ReadonlyMap<string, ThreadLook> = new Map()

/**
 * The threads' looks, read again only when an edit reaches the sections at the note's end (or could make one).
 * A note without comments (`commentsPresent`) is never read.
 */
export const threadLooks = StateField.define<ReadonlyMap<string, ThreadLook>>({
	create: (state) => (state.field(commentsPresent) ? looksOf(state.doc.toString()) : NO_LOOKS),
	update(looks, tr) {
		if (!tr.docChanged) return looks
		if (!tr.state.field(commentsPresent)) return NO_LOOKS
		const watch = noteTail(tr.startState)?.from ?? tr.startState.doc.length
		let reread = false
		tr.changes.iterChanges((_fromA, toA, _fromB, _toB, inserted) => {
			reread ||= toA >= watch || inserted.toString().includes('oxidian-') || inserted.toString().includes('-->')
		})
		return reread ? looksOf(tr.state.doc.toString()) : looks
	}
})

/** Which thread's text is hovered and which is open (deeper tint, full highlight). */
interface Emphasis {
	hover: string | null
	open: string | null
}

const setEmphasis = StateEffect.define<{ thread: string | null; how: 'hover' | 'open' }>()

/** Settings changed (or the people list): redraw the highlight and measure again. */
export const refreshComments = StateEffect.define<null>()

const emphasisField = StateField.define<Emphasis>({
	create: () => ({ hover: null, open: null }),
	update(value, tr) {
		for (const effect of tr.effects) if (effect.is(setEmphasis)) value = { ...value, [effect.value.how]: effect.value.thread }
		return value
	}
})

/**
 * @description The highlight on commented text: a tint of the theme's accent underlined in the starter's colour,
 *   deeper while hovered, full while its card is open, none once resolved (unless its card is open). Only
 *   threads that have lines in the note are marked. `highlight` off: no tint, still clickable.
 */
export function highlightDecorations(state: EditorState, settings: CommentsSettings, color: (by: string, name: string) => string): DecorationSet {
	if (!settings.enabled) return Decoration.none
	const anchors = state.field(anchorField, false)
	const looks = state.field(threadLooks, false)
	if (!anchors || !looks) return Decoration.none
	const emphasis = state.field(emphasisField, false) ?? { hover: null, open: null }
	const marks: { from: number; to: number; deco: Decoration }[] = []
	for (const [thread, ranges] of anchors) {
		const look = looks.get(thread)
		if (!look || (look.resolved && emphasis.open !== thread)) continue
		const cls = ['oxidian-comment-anchor']
		if (!settings.highlight) cls.push('is-plain')
		if (emphasis.hover === thread) cls.push('is-hover')
		if (emphasis.open === thread) cls.push('is-open')
		const deco = Decoration.mark({
			class: cls.join(' '),
			attributes: { 'data-oxidian-thread': thread, style: `--oxidian-comments-author: ${color(look.by, look.name)}` }
		})
		for (const r of ranges) if (r.closeFrom > r.openTo) marks.push({ from: r.openTo, to: r.closeFrom, deco })
	}
	marks.sort((a, b) => a.from - b.from || a.to - b.to)
	const builder = new RangeSetBuilder<Decoration>()
	for (const m of marks) builder.add(m.from, m.to, m.deco)
	return builder.finish()
}

/*
	──────────────────────────────
	   Writing into a note's editor
	──────────────────────────────
*/

/**
 * @description Applies one comments write to a note's editor (impl-plan §1, "Notes, Live Preview"). Undoable
 *   (a thread created, placed again or deleted): the anchor's tags and the section edits in one transaction,
 *   isolated in the editor's history, Yjs's capture ended before and after, so it is one undo step everywhere.
 *   Not undoable: `ports.writeUntracked`.
 * @param view - the note's editor
 * @param change - the write
 * @param ports - how to write untracked, and end Yjs's undo step
 * @throws Error when the anchor can't be placed (its text is gone, or is now code, maths or a heading); nothing
 *   is written then
 */
export function writeToEditor(view: EditorView, change: CommentWrite, ports: Pick<NoteHostPorts, 'writeUntracked' | 'startUndoStep'>): void {
	const { state } = view
	if (!change.undoable) {
		ports.writeUntracked(view, [...change.section(state.doc.toString())])
		return
	}

	let anchor: ChangeSpec[] = []
	if (change.anchor?.kind === 'add') {
		const spot = spotOf(change.anchor.draft)
		if (!spot) throw new Error('That spot is not in this note.')
		const refusal = commentRefusal(state, spot.from, spot.to)
		if (refusal) throw new Error(refusal)
		anchor = anchorInsertions(state.doc, spot.from, spot.to, change.anchor.thread)
		if (!anchor.length) throw new Error('Select the text to comment on.')
	} else if (change.anchor?.kind === 'remove') {
		anchor = anchorRemovals(state.field(anchorField), change.anchor.thread)
	}
	writeOneStep(view, { kind: change.anchor?.kind ?? 'add', changes: anchor }, change.section, ports)
}

/**
 * @description Writes a thread's anchor and its section edits as ONE undo step of the note (a new thread, or a
 *   deleted one), in both histories (CodeMirror's, and Yjs's with sync on). A note's first comment puts the empty
 *   section in first, outside undo, so undoing the comment takes back only its anchor and its own lines: a reply
 *   written meanwhile then stays inside a section that still reads (its thread detached), never a bare line of
 *   JSON in the note.
 * @param anchor - the anchor's changes in the editor's positions now (tags in the text, or a drawing's or a
 *   sheet's block rewritten with its pin or cell), and whether the thread is made or deleted
 * @param section - the section edits, worked out against the text when they're applied
 * @param specs - how the changes become the transaction: `commentSpecs` (tags nested around the marks they
 *   cross) unless given; a block's rewrite needs no nesting
 */
export function writeOneStep(
	view: EditorView,
	anchor: { kind: 'add' | 'remove'; changes: readonly ChangeSpec[] },
	section: CommentWrite['section'],
	ports: Pick<NoteHostPorts, 'writeUntracked' | 'startUndoStep'>,
	specs: (state: EditorState, anchor: readonly ChangeSpec[], section: readonly ChangeSpec[]) => TransactionSpec[] = commentSpecs
): void {
	let { state } = view
	let changes: ChangeSpec[] = [...anchor.changes]
	const before = state.doc.toString()
	if (anchor.kind === 'add' && !findSections(before).length && section(before).length) {
		const wrapper = newSectionEdit(before, [])
		const moved = ChangeSet.of(changes, state.doc.length).map(ChangeSet.of([wrapper], state.doc.length), true)
		ports.writeUntracked(view, [wrapper])
		state = view.state
		changes = []
		moved.iterChanges((from, to, _fromB, _toB, inserted) => changes.push({ from, to, insert: inserted.toString() }))
	}
	const edits: TextEdit[] = [...section(state.doc.toString())]
	if (!changes.length && !edits.length) return

	const [first, ...rest] = specs(state, changes, edits)
	const userEvent = anchor.kind === 'remove' ? `${commentsEvent}.delete` : `${commentsEvent}.add`
	ports.startUndoStep(view)
	view.dispatch({ ...first, userEvent, annotations: isolateHistory.of('full') }, ...rest)
	ports.startUndoStep(view)
}

/*
	──────────────────────────────
	   The host
	──────────────────────────────
*/

/** The editor views that host comments, for the menus, commands and pointer handlers. */
const hosts = new WeakMap<EditorView, NoteHost>()

/** The note host of an editor, or undefined when it isn't a note's own editor. */
export const noteHostOf = (view: EditorView): NoteHost | undefined => hosts.get(view)

/** Where the gutter column is in the scroller, as last measured. */
interface Column {
	left: number
	width: number
}

/** A note's Live Preview editor as a comments host. */
export class NoteHost implements CommentHost {
	readonly kind = 'note'
	readonly presentation = 'gutter'
	readonly path: string
	readonly view: EditorView
	readonly layers: { content: HTMLElement; pane: HTMLElement }

	#ports: NoteHostPorts
	#listeners = new Set<(what: 'text' | 'layout') => void>()
	#views: AnchorView[] = []
	#column: Column = { left: 0, width: 0 }
	/** Spots of drafts not yet written, mapped through each edit. */
	#spots = new Set<NoteSpot>()
	#scrollFrame = 0

	constructor(view: EditorView, path: string, ports: NoteHostPorts) {
		this.view = view
		this.path = path
		this.#ports = ports
		const doc = view.dom.ownerDocument
		const content = doc.createElement('div')
		content.className = 'oxidian-comments-note-layer'
		const pane = doc.createElement('div')
		pane.className = 'oxidian-comments-pane-layer'
		view.scrollDOM.appendChild(content)
		view.dom.appendChild(pane)
		this.layers = { content, pane }
		view.scrollDOM.addEventListener('scroll', this.#onScroll, { passive: true })
		hosts.set(view, this)
		this.measure()
	}

	/**
	 * Follows the editor: text changes, spots mapped, and a new measure when anything moved. A note without
	 * comments, no draft open and nothing drawn is left alone: no text copied, nothing measured (`draftOf` measures).
	 */
	update(update: ViewUpdate): void {
		for (const spot of this.#spots) {
			spot.from = update.changes.mapPos(spot.from, 1)
			spot.to = Math.max(spot.from, update.changes.mapPos(spot.to, -1))
		}
		const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshComments)))
		const involved = update.startState.field(commentsPresent) || update.state.field(commentsPresent)
		if (!involved && !this.#spots.size && !this.#views.length && !refreshed) return
		if (update.docChanged) this.#emit('text')
		if (update.docChanged || update.viewportChanged || update.geometryChanged || update.heightChanged || refreshed) this.measure()
	}

	destroy(): void {
		if (hosts.get(this.view) === this) hosts.delete(this.view)
		this.view.scrollDOM.removeEventListener('scroll', this.#onScroll)
		cancelAnimationFrame(this.#scrollFrame)
		this.layers.content.remove()
		this.layers.pane.remove()
		this.#listeners.clear()
	}

	/** Scrolling moves the content layer natively; only what's fixed over the pane (pop-overs) needs telling. */
	#onScroll = () => {
		cancelAnimationFrame(this.#scrollFrame)
		this.#scrollFrame = requestAnimationFrame(() => this.#emit('layout'))
	}

	#emit(what: 'text' | 'layout'): void {
		for (const listener of [...this.#listeners]) listener(what)
	}

	/** Measures the column and every thread's first line, in the editor's measure cycle. */
	measure(): void {
		this.view.requestMeasure({ key: this, read: (view) => this.#read(view), write: (measured) => this.#apply(measured) })
	}

	#read(view: EditorView): { column: Column; anchors: AnchorView[] } {
		const scroller = view.scrollDOM
		const S = scroller.getBoundingClientRect()
		const C = view.contentDOM.getBoundingClientRect()
		const { scrollTop, scrollLeft } = scroller
		const scrollbar = Math.max(0, scroller.offsetWidth - scroller.clientWidth)
		const gutters = (view.dom.querySelector('.cm-gutters') as HTMLElement | null)?.getBoundingClientRect().width ?? 0

		const right = this.#ports.settings().side !== 'left'
		const room = right ? S.right - C.right - scrollbar : C.left - S.left - gutters
		const width = Math.max(0, Math.floor(room - COLUMN_GAP - EDGE_GAP))
		const left = right ? C.right - S.left + scrollLeft + COLUMN_GAP : C.left - S.left + scrollLeft - COLUMN_GAP - width
		const column = { left, width }

		const docTop = view.documentTop - S.top + scrollTop
		const anchors: AnchorView[] = []
		for (const [thread, ranges] of view.state.field(anchorField)) {
			const from = ranges[0].openTo
			const inView = from >= view.viewport.from && from <= view.viewport.to
			const coords = inView ? view.coordsAtPos(from, 1) : null
			const block = view.lineBlockAt(from)
			const y = coords ? coords.top - S.top + scrollTop : block.top + docTop
			const x = coords ? coords.left - S.left + scrollLeft - left : C.left - S.left + scrollLeft - left
			const h = coords ? coords.bottom - coords.top : block.height
			anchors.push({ thread, at: { x, y }, box: { x, y, w: Math.max(0, C.right - (coords?.left ?? C.left)), h }, look: 'text' })
		}
		anchors.sort((a, b) => a.at.y - b.at.y)
		return { column, anchors }
	}

	#apply({ column, anchors }: { column: Column; anchors: AnchorView[] }): void {
		this.#column = column
		this.#views = anchors
		const { style } = this.layers.content
		style.left = `${column.left}px`
		style.width = `${column.width}px`
		this.#emit('layout')
	}

	contentToPane(p: Point): Point {
		const S = this.view.scrollDOM.getBoundingClientRect()
		const E = this.view.dom.getBoundingClientRect()
		return {
			x: p.x + this.#column.left - this.view.scrollDOM.scrollLeft + S.left - E.left,
			y: p.y - this.view.scrollDOM.scrollTop + S.top - E.top
		}
	}

	visible(): Rect {
		const scroller = this.view.scrollDOM
		const S = scroller.getBoundingClientRect()
		const E = this.view.dom.getBoundingClientRect()
		return { x: S.left - E.left, y: S.top - E.top, w: scroller.clientWidth, h: scroller.clientHeight }
	}

	text(): string {
		return this.view.state.doc.toString()
	}

	anchors(): readonly AnchorView[] {
		return this.#views
	}

	/** The gutter column's width, as the editor's measure cycle last found it (no layout read here). */
	contentWidth(): number {
		return this.#column.width
	}

	subscribe(changed: (what: 'text' | 'layout') => void): () => void {
		this.#listeners.add(changed)
		return () => this.#listeners.delete(changed)
	}

	/** Scrolls the thread's first line to the middle; resolves once the editor has measured again. */
	reveal(thread: string): Promise<boolean> {
		const ranges = this.view.state.field(anchorField).get(thread)
		if (!ranges?.length) return Promise.resolve(false)
		this.view.dispatch({ effects: EditorView.scrollIntoView(ranges[0].openTo, { y: 'center' }) })
		return new Promise((resolve) => this.view.requestMeasure({ read: () => null, write: () => resolve(true) }))
	}

	/** "Place again": the current selection, when a comment may go there (else the person is told why). */
	pick(): Promise<Draft | null> {
		const { from, to } = this.view.state.selection.main
		const refusal = commentRefusal(this.view.state, from, to)
		if (refusal) {
			this.#ports.tell(refusal)
			return Promise.resolve(null)
		}
		return Promise.resolve(this.draftOf(from, to))
	}

	/** A draft on `from`…`to` (already checked with `commentRefusal`), its card level with the first line. */
	draftOf(from: number, to: number): Draft {
		const spot: NoteSpot = { from, to }
		this.#spots.add(spot)
		// (Abandoned drafts aren't told apart from open ones: the oldest go once there are many.)
		if (this.#spots.size > 16) this.#spots.delete(this.#spots.values().next().value!)
		// (A note without comments isn't measured while typing: the column is measured now, for the card.)
		this.measure()
		return { at: { x: 0, y: this.#contentY(from) }, spot }
	}

	/** Where `pos`'s line is, in the content layer's coordinates. */
	#contentY(pos: number): number {
		const scroller = this.view.scrollDOM
		const coords = this.view.coordsAtPos(pos, 1)
		const S = scroller.getBoundingClientRect()
		if (coords) return coords.top - S.top + scroller.scrollTop
		return this.view.lineBlockAt(pos).top + this.view.documentTop - S.top + scroller.scrollTop
	}

	cannotWrite(): string | null {
		return noteStateRefusal(this.view.state) ?? this.#ports.gate(this.path)
	}

	async write(change: CommentWrite): Promise<void> {
		const reason = this.cannotWrite()
		if (reason) throw new Error(reason)
		writeToEditor(this.view, change, this.#ports)
		const spot = change.anchor?.kind === 'add' ? spotOf(change.anchor.draft) : null
		if (spot) this.#spots.delete(spot)
	}

	/** Deepens the hovered thread's tint, or fully highlights the open one. */
	emphasize(thread: string | null, how: 'hover' | 'open'): void {
		// (Never inside an editor update: the cards call this from their own handlers, which can run in one.)
		queueMicrotask(() => {
			if (hosts.get(this.view) !== this) return
			if (this.view.state.field(emphasisField)[how] === thread) return
			this.view.dispatch({ effects: setEmphasis.of({ thread, how }) })
		})
	}
}

/*
	──────────────────────────────
	   The editor extension
	──────────────────────────────
*/

/** What the extension needs beyond the host's own ports: the shared UI, and which editors are notes. */
export interface NoteCommentsServices extends NoteHostPorts {
	/** `CommentsUI.attach`. */
	attach(host: NoteHost, owner: object): () => void
	/** `CommentsUI.draft`, `open` and `hover`. */
	draft(host: NoteHost, draft: Draft): void
	open(host: NoteHost, thread: string): void
	hover(host: NoteHost, thread: string | null): void
	/** The note an editor shows and the leaf that owns it, or null when it isn't a note's own editor. */
	noteOf(view: EditorView): { path: string; owner: object } | null
	/** The path of the note an editor state belongs to, or null (a cut's paste asks the build gate for it). */
	notePathOf?(state: EditorState): string | null
	/** Opens the comments panel: the "Add comment" button's right-click. */
	openPanel?(): void
	/** Mounts the "Add comment" button beside the format bar's round button (`CommentThreadAction.mountButton`). */
	mountButton?: CommentThreadAction['mountButton']
}

/**
 * @description Starts a new thread on the editor's selection: opens its card, or tells why it can't.
 * @returns whether a card was opened
 */
export function addComment(view: EditorView, services: Pick<NoteCommentsServices, 'draft' | 'tell' | 'settings'>): boolean {
	const host = noteHostOf(view)
	if (!host || !services.settings().enabled) return false
	const { from, to } = view.state.selection.main
	const refusal = commentRefusal(view.state, from, to) ?? host.cannotWrite()
	if (refusal) {
		services.tell(refusal)
		return false
	}
	services.draft(host, host.draftOf(from, to))
	return true
}

/** Whether "Add comment" is offered for the editor's selection now. */
export function canAddComment(view: EditorView, settings: CommentsSettings): boolean {
	if (!settings.enabled || !noteHostOf(view)) return false
	const { from, to } = view.state.selection.main
	return commentRefusal(view.state, from, to) === null
}

/** The thread whose highlighted text an event happened on, or null. */
const threadOfEvent = (event: Event): string | null =>
	((event.target as Element | null)?.closest?.('[data-oxidian-thread]') as HTMLElement | null)?.dataset.oxidianThread ?? null

/**
 * @description Everything comments need in a note's editor: the anchors, the highlight, the host (made once the
 *   editor is known to be a note's own, made again when it shows another note), the pointer on commented text,
 *   and the "Add comment" button beside the format bar's round button.
 */
export function noteComments(services: NoteCommentsServices): Extension {
	const hostPlugin = ViewPlugin.fromClass(
		class {
			host: NoteHost | null = null
			detach: (() => void) | null = null
			alive = true

			constructor(readonly view: EditorView) {
				// (Obsidian says which note an editor shows only once it has made it.)
				queueMicrotask(() => this.alive && this.follow())
			}

			/** Makes, keeps or replaces the host for the note the editor shows now. */
			follow(): void {
				const note = services.noteOf(this.view)
				if (note?.path === this.host?.path && note) return
				this.drop()
				if (!note) return
				this.host = new NoteHost(this.view, note.path, services)
				this.detach = services.attach(this.host, note.owner)
			}

			drop(): void {
				this.detach?.()
				this.host?.destroy()
				this.detach = null
				this.host = null
			}

			update(update: ViewUpdate): void {
				if (services.noteOf(this.view)?.path !== this.host?.path) queueMicrotask(() => this.alive && this.follow())
				this.host?.update(update)
			}

			destroy(): void {
				this.alive = false
				this.drop()
			}
		}
	)

	const highlight = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet
			constructor(view: EditorView) {
				this.decorations = highlightDecorations(view.state, services.settings(), services.color)
			}
			update(update: ViewUpdate): void {
				const changed =
					update.docChanged ||
					update.startState.field(anchorField) !== update.state.field(anchorField) ||
					update.startState.field(threadLooks) !== update.state.field(threadLooks) ||
					update.startState.field(emphasisField) !== update.state.field(emphasisField) ||
					update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshComments)))
				if (changed) this.decorations = highlightDecorations(update.state, services.settings(), services.color)
			}
		},
		{ decorations: (plugin) => plugin.decorations }
	)

	/**
	 * A cut's first paste (or drop) into a note without a comments section: the empty section goes in first,
	 * outside undo, before CodeMirror applies the paste (whose filter adds the lines: `format-section.ts`).
	 */
	const sectionFirst = (view: EditorView, text: string | undefined) => {
		const host = noteHostOf(view)
		if (!host || !text || host.cannotWrite()) return
		const wrapper = sectionBeforePaste(text, view.state.doc.toString())
		if (wrapper) services.writeUntracked(view, [wrapper])
	}

	const pointer = EditorView.domEventHandlers({
		paste(event, view) {
			sectionFirst(view, event.clipboardData?.getData('text/plain'))
			return false
		},
		drop(event, view) {
			sectionFirst(view, event.dataTransfer?.getData('text/plain') || event.dataTransfer?.getData('Text'))
			return false
		},
		click(event, view) {
			const thread = threadOfEvent(event)
			const host = noteHostOf(view)
			if (thread && host && services.settings().enabled) services.open(host, thread)
			return false
		},
		mouseover(event, view) {
			const host = noteHostOf(view)
			if (host && services.settings().enabled) services.hover(host, threadOfEvent(event))
			return false
		},
		mouseleave(_event, view) {
			const host = noteHostOf(view)
			if (host) services.hover(host, null)
			return false
		}
	})

	return [
		commentsPresent,
		anchorField,
		threadLooks,
		emphasisField,
		hostPlugin,
		highlight,
		pointer,
		commentThreadAction.of({
			offered: () => services.settings().enabled,
			available: (view) => canAddComment(view, services.settings()),
			run: (view) => void addComment(view, services),
			panel: () => services.openPanel?.(),
			mountButton: services.mountButton
		}),
		commentsWriteGate.of({
			gate: (state) => {
				const path = services.notePathOf?.(state)
				return path ? services.gate(path) : null
			},
			tell: services.tell
		})
	]
}

/** The anchors of an editor's note, for the Reading view host and tests. */
export const anchorsOf = (state: EditorState): AnchorMap => state.field(anchorField)
