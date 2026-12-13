/*
	The contract between the shared comments UI and each place comments live (notes, Reading view, drawings,
	sheets, PDFs). Types only, no Obsidian runtime. See .claude/comments/impl-plan.md §1: other units implement
	these exactly as written, so change them only together with every host.
*/

import type { Edit } from '@oxidian/comments/section'

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

/** Where a placed thread is drawn now, in `CommentHost.layers.content` coordinates (CSS px). */
export interface AnchorView {
	thread: string
	/** The pin's tip (drawings, sheets, PDFs); the start of the commented text's first visual line (notes). */
	at: Point
	/** What it's on (shape box, cell, first line of text): for the leader line, hover and the highlight. */
	box?: Rect
	/** 'cell': a whole-cell sheet comment (corner triangle). 'text': note text (gutter card, no pin). */
	look?: 'pin' | 'cell' | 'text'
	/** In the file but not drawable now (Reading view section not rendered, hidden row, another PDF page). */
	offscreen?: boolean
}

/** A spot picked for a new thread (or for placing a detached one again). Nothing is written yet. */
export interface Draft {
	at: Point
	/** The host's own description of the anchor to be: a selection range, a target with fx/fy, a cell with its edges. Opaque to the UI. */
	readonly spot: unknown
}

export type AnchorChange =
	| { kind: 'add'; thread: string; draft: Draft }
	| { kind: 'remove'; thread: string }

export interface CommentWrite {
	/** Section edits, worked out against the text the host has when it applies them (it may have changed while it waited). */
	section(text: string): readonly Edit[]
	/** Only when a thread is created, placed again or deleted. */
	anchor?: AnchorChange
	/** true: one undo step in the file (create or delete a thread). false: replies, resolves, reopens and edits stay out of undo. */
	undoable: boolean
}

export interface CommentHost {
	readonly kind: 'note' | 'reading' | 'drawing' | 'sheet' | 'pdf'
	/** The file whose comments section holds the threads (a PDF's companion note, the note holding a block). */
	readonly path: string
	/** content: moves with the content (scroller child or camera space); anchors are in its coordinates. pane: fixed over the pane, for cards and pop-overs. */
	readonly layers: { content: HTMLElement; pane: HTMLElement }
	/** Notes, Reading view and PDFs: a gutter column. Drawings and sheets: pins with pop-over cards. */
	readonly presentation: 'gutter' | 'pins'
	contentToPane(p: Point): Point
	/** The pane's visible box in pane coordinates (cards stay inside it). */
	visible(): Rect
	/** The file's text now (the CodeMirror doc, or the view's `data`). */
	text(): string
	/** Threads anchored in this host, in reading order. */
	anchors(): readonly AnchorView[]
	/**
	 * The content layer's free width (a gutter's column), as the host last measured it. Without it the pane reads
	 * the layer's `clientWidth`, which forces a layout on every event.
	 */
	contentWidth?(): number
	/** 'text' when text() changed; 'layout' on scroll, zoom, resize or re-render. Returns the unsubscribe. */
	subscribe(changed: (what: 'text' | 'layout') => void): () => void
	/** Brings a thread's anchor into view. Reading view scrolls to its source line, then resolves once the line is drawn. */
	reveal(thread: string): Promise<boolean>
	/** Used by "Place again": the selection (notes), the Comment tool's next click (drawings, sheets). Null when cancelled. */
	pick?(): Promise<Draft | null>
	/** Why comments can't be written here now (read-only, an unclosed block, the build gate), or null. */
	cannotWrite(): string | null
	/** Applies one write, or rejects and writes nothing. */
	write(change: CommentWrite): Promise<void>
	/** The host's own emphasis: notes deepen the tint, drawings outline the target. */
	emphasize?(thread: string | null, how: 'hover' | 'open'): void
	/**
	 * Pins mode: a thread's pin was dragged and dropped with its tip at `at` (content coordinates). Drawings
	 * pin it again to what's there. Pins can't be dragged where this is missing.
	 */
	movePin?(thread: string, at: Point): void
}
