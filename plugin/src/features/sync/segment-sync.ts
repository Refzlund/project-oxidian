import { Annotation, EditorState, Transaction, type ChangeSpec, type Extension, type TransactionSpec } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import type * as Y from 'yjs'
import { applyChange, changeBetween, joinTexts } from '@oxidian/notes'

/** Marks the editor changes that came from the note's segments (other people, the disk), so they aren't sent back. */
export const segmentSyncAnnotation = Annotation.define<true>()

/** The editor's typing, as Yjs sees it. */
export const EDITOR_ORIGIN = 'editor'

interface Target {
	readonly state: EditorState
	dispatch(spec: TransactionSpec): void
}

/**
 * Keeps one editor and a large note's segments the same: the editor is the whole note, each segment is a Yjs
 * document of its own. Typing goes into the segments it covers (an edit across a boundary into both); a change to
 * a segment becomes the same change in the editor, at that segment's place. Undo is the editor's own, and only
 * records this person's typing.
 */
export class SegmentSync {
	private observed: { text: Y.Text; fn: (e: Y.YTextEvent) => void }[] = []

	constructor(
		private readonly texts: () => Y.Text[],
		private readonly target: Target
	) {
		this.observe()
	}

	/** One of this editor's transactions: typing (not ours) goes into the segments. */
	local(tr: Transaction): void {
		if (!tr.docChanged || tr.annotation(segmentSyncAnnotation)) return
		const texts = this.texts()
		const changes: { from: number; to: number; insert: string }[] = []
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ from: fromA, to: toA, insert: inserted.toString() }))
		// Positions are in the old text: from the end back, so earlier ones stay where they were.
		for (const c of changes.reverse()) applyChange(texts, c.from, c.to, c.insert, EDITOR_ORIGIN)
	}

	/** Makes the editor show exactly the segments' text (after their layout changed, or if anything drifted). */
	reconcile(): void {
		const want = joinTexts(this.texts())
		const have = this.target.state.doc.toString()
		const c = changeBetween(have, want)
		if (!c) return
		this.target.dispatch({
			changes: { from: c.at, to: c.at + c.remove, insert: c.insert },
			annotations: [segmentSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
		})
	}

	/** Watches the segments as they are now (after a layout change: the new ones). */
	observe(): void {
		this.unobserve()
		for (const text of this.texts()) {
			const fn = (e: Y.YTextEvent) => this.remote(text, e)
			text.observe(fn)
			this.observed.push({ text, fn })
		}
	}

	private remote(text: Y.Text, e: Y.YTextEvent): void {
		if (e.transaction.origin === EDITOR_ORIGIN) return
		const texts = this.texts()
		const i = texts.indexOf(text)
		if (i < 0) return
		// Each segment is its own document: one changing leaves the others' lengths as they were.
		let pos = 0
		for (let k = 0; k < i; k++) pos += texts[k].length
		const changes: ChangeSpec[] = []
		for (const d of e.delta) {
			if (d.retain) pos += d.retain
			else if (typeof d.insert === 'string') changes.push({ from: pos, insert: d.insert })
			else if (d.delete) {
				changes.push({ from: pos, to: pos + d.delete })
				pos += d.delete
			}
		}
		if (!changes.length) return
		const length = this.target.state.doc.length
		const before = joinTexts(texts).length - (e.delta.reduce((n, d) => n + (typeof d.insert === 'string' ? d.insert.length : 0) - (d.delete ?? 0), 0))
		if (before !== length) {
			// The editor wasn't showing this note as the segments were: show them as they are now.
			this.reconcile()
			return
		}
		this.target.dispatch({ changes, annotations: [segmentSyncAnnotation.of(true), Transaction.addToHistory.of(false)] })
	}

	private unobserve(): void {
		for (const { text, fn } of this.observed) text.unobserve(fn)
		this.observed = []
	}

	destroy(): void {
		this.unobserve()
	}
}

/** The editor side of a note in several segments; `texts` gives them as the layout is now. */
export function segmentsExtension(texts: () => Y.Text[], readOnly: boolean): Extension {
	const plugin = ViewPlugin.define((view: EditorView) => {
		const sync = new SegmentSync(texts, view)
		// Not during the editor's own update: a moment later.
		queueMicrotask(() => {
			try {
				sync.reconcile()
			} catch {
				// the editor closed meanwhile
			}
		})
		return {
			update(u) {
				for (const tr of u.transactions) sync.local(tr)
			},
			destroy() {
				sync.destroy()
			}
		}
	})
	return [plugin, ...(readOnly ? [EditorState.readOnly.of(true)] : [])]
}
