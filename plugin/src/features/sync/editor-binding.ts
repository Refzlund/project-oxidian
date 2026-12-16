import { Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { MarkdownView, Notice, type App } from 'obsidian'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import * as Y from 'yjs'
import { merge3 } from '@oxidian/content'
import { changeBetween, joinTexts, setSegmentsText } from '@oxidian/notes'
import type { LiveNote, SyncEngine } from '@oxidian/sync-client'
import { segmentsExtension, segmentSyncAnnotation } from './segment-sync'
import { SEGMENT_CURSOR, segmentCursors } from './segment-cursors'

/*
	Comment writes that must stay out of undo (replies, resolves, reopens, edits: Docs/Comments (design).md → Undo)
	go through `writeUntracked`. In a note bound in one segment they are written to the Y.Text with
	`commentsOrigin`, which Yjs's undo manager doesn't track (it tracks yCollab's own origin); yCollab mirrors
	them into the editor with `ySyncAnnotation`, which the extender in `configure` keeps out of the editor's
	history too.
*/

/** The Yjs origin of comment writes kept out of undo: never a tracked origin of any `Y.UndoManager`. */
export const commentsOrigin = { name: 'oxidian.comments' }

/** One edit to a note's text, in the text's offsets before any edit. */
export interface TextEdit {
	from: number
	to: number
	insert: string
}

/**
 * @description Writes `edits` so that neither the editor's undo nor Yjs's undo can take them back. With `ytext`
 *   (the note's one bound segment), through the Y.Text in one Yjs transaction with `commentsOrigin`; without it,
 *   through the editor with `addToHistory` off, user event `oxidian.comments` (a note in several segments, or
 *   no sync).
 * @param cm - the note's editor
 * @param ytext - the Y.Text yCollab binds the editor to, or null
 * @param edits - edits against the editor's text now (the Y.Text holds the same text while bound)
 */
export function writeUntrackedTo(cm: EditorView, ytext: Y.Text | null, edits: readonly TextEdit[]): void {
	if (!edits.length) return
	if (ytext?.doc) {
		// From the end, so each edit's offsets still hold.
		const ordered = [...edits].sort((a, b) => b.from - a.from || b.to - a.to)
		ytext.doc.transact(() => {
			for (const { from, to, insert } of ordered) {
				if (to > from) ytext.delete(from, to - from)
				if (insert) ytext.insert(from, insert)
			}
		}, commentsOrigin)
		return
	}
	cm.dispatch({ changes: [...edits], annotations: Transaction.addToHistory.of(false), userEvent: 'oxidian.comments' })
}

interface Binding {
	path: string
	live: LiveNote
	/** Yjs's undo, for a note in one segment; a note in several uses the editor's own. */
	undo: Y.UndoManager | null
}

/** A text with every line break as `\n` (CodeMirror shows a file's `\r\n` as `\n`). */
const lf = (text: string) => text.replace(/\r\n?/g, '\n')

/**
 * @description What an editor shows once it binds to its note: the synced text, with whatever the editor holds
 *   beyond the text the note was opened from merged in (typing Obsidian hasn't saved yet, or typed while it opened).
 *   Line breaks are compared as `\n`, deliberately: the editor shows a file's `\r\n` as `\n`, and that alone is
 *   no typing (taking it as such would rewrite every line break of the note, on every device).
 * @param read - the note's text as the engine took it in from the disk (`LiveNote.read`)
 * @param typed - the editor's text now
 * @param synced - the note's document's text
 * @returns `text`: what the document should hold; `typing`: it holds typing the document must take (merged with
 *   `synced`, in `synced`'s line breaks when those are all `\r\n`); `clash`: the typing couldn't be merged, and
 *   `text` is `synced` (the caller keeps the typing elsewhere)
 */
export function boundText(read: string, typed: string, synced: string): { text: string; typing: boolean; clash: boolean } {
	if (lf(typed) === lf(read)) return { text: synced, typing: false, clash: false }
	const merged = merge3(lf(read), lf(typed), lf(synced))
	if (!('text' in merged)) return { text: synced, typing: false, clash: true }
	const crlf = synced.includes('\r\n') && !/(^|[^\r])\n/.test(synced)
	const text = crlf ? merged.text.replace(/\n/g, '\r\n') : merged.text
	return lf(text) === lf(synced) ? { text: synced, typing: false, clash: false } : { text, typing: true, clash: false }
}

/**
 * Binds every open Markdown editor to its note's Yjs document, with other people's cursors. One compartment per
 * editor state holds the binding, so switching notes in a tab rebinds just that editor.
 */
export class EditorBindings {
	readonly compartment = new Compartment()
	private readonly bound = new Map<EditorView, Binding>()
	private readonly pending = new Set<EditorView>()
	private readonly retries = new Map<string, number>()

	constructor(
		private readonly app: App,
		private readonly engine: () => SyncEngine | null
	) {}

	extension(): Extension {
		return this.compartment.of([])
	}

	/** Matches bindings to what's open now: binds new notes, unbinds closed or switched ones. */
	async refresh(): Promise<void> {
		const engine = this.engine()
		const seen = new Set<EditorView>()
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view
			if (!(view instanceof MarkdownView) || !view.file) continue
			const cm = (view.editor as unknown as { cm?: EditorView }).cm
			if (!cm) continue
			seen.add(cm)
			const current = this.bound.get(cm)
			if (current?.path === view.file.path) continue
			if (current) this.unbind(cm)
			if (engine && !this.pending.has(cm)) await this.bind(engine, view, cm, view.file.path)
		}
		for (const cm of [...this.bound.keys()]) if (!seen.has(cm)) this.unbind(cm)
	}

	/** Notes whose binding waits (opening found them not synced yet): the next connection tries them again. */
	get waiting(): boolean {
		return this.retries.size > 0
	}

	/**
	 * @description Binds `cm` to the note at `path`, as long as `view` still shows that note: after each wait it looks
	 *   again, and a tab switched to another note meanwhile is let go (and bound to that one by the refresh after).
	 */
	private async bind(engine: SyncEngine, view: MarkdownView, cm: EditorView, path: string): Promise<void> {
		this.pending.add(cm)
		let moved = false
		try {
			const live = await engine.openNote(path)
			if (view.file?.path !== path) {
				// Switched to another note while this one opened: its editor holds that note's text, never this one's.
				moved = true
				live?.close()
				return
			}
			if (!live) {
				// Not synced yet (a brand-new note, a rename still queued, or offline): look again shortly, a few times,
				// and again when sync next connects.
				const tries = (this.retries.get(path) ?? 0) + 1
				this.retries.set(path, tries)
				if (tries <= 10) window.setTimeout(() => void this.refresh(), 1000)
				return
			}
			const typed = cm.state.doc.toString()
			const shown = boundText(live.read, typed, joinTexts(live.segments()))
			if (shown.typing) setSegmentsText(live.segments(), shown.text, 'editor')
			if (shown.clash) {
				// The typing is kept beside the note; the editor shows the synced text once bound.
				const copy = await engine.keepConflictCopy(path, typed).catch(() => null)
				new Notice(copy ? `Couldn't merge what you typed in ${path} while it opened; it's kept in ${copy}.` : `Couldn't merge what you typed in ${path} while it opened, nor keep it aside.`, 0)
				if (view.file?.path !== path) {
					moved = true
					live.close()
					return
				}
			}
			const binding: Binding = { path, live, undo: null }
			this.configure(cm, binding)
			this.retries.delete(path)
			this.bound.set(cm, binding)
			// Split or joined (by this device, another, or the server): bind to the new segments.
			live.onLayout(() => {
				if (this.bound.get(cm) !== binding) return
				try {
					this.configure(cm, binding)
				} catch {
					this.unbind(cm)
				}
			})
			live.onClosed((reason) => {
				this.unbind(cm)
				new Notice(reason === 'hidden' ? `You no longer have access to ${path}.` : `${path} was deleted.`)
			})
		} finally {
			this.pending.delete(cm)
			if (moved) void this.refresh()
		}
	}

	/**
	 * A note in one segment: Yjs's binding, with other people's cursors and Yjs's undo (only this person's changes).
	 * A note in several: the segments binding, with the editor's own undo, which records only this person's typing.
	 * Either way, Obsidian's history must not record other people's edits, or its undo would take back their typing.
	 */
	private configure(cm: EditorView, binding: Binding): void {
		const { live } = binding
		binding.undo?.destroy()
		binding.undo = null
		// Unbound first, so nothing the old binding watched sees the editor brought up to date.
		cm.dispatch({ effects: this.compartment.reconfigure([]) })
		const segments = live.segments()
		const c = changeBetween(cm.state.doc.toString(), joinTexts(segments))
		if (c)
			cm.dispatch({
				changes: { from: c.at, to: c.at + c.remove, insert: c.insert },
				annotations: [segmentSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
			})
		let extensions: Extension[]
		if (segments.length === 1) {
			const text = segments[0]
			// Cursors from when the note was in several segments aren't drawn by y-codemirror.
			if (live.awareness.getLocalState()) live.awareness.setLocalStateField(SEGMENT_CURSOR, null)
			binding.undo = new Y.UndoManager(text)
			extensions = [
				yCollab(text, live.awareness, { undoManager: binding.undo }),
				Prec.highest(keymap.of(yUndoManagerKeymap)),
				EditorState.transactionExtender.of((tr) =>
					tr.annotation(ySyncAnnotation) ? { annotations: Transaction.addToHistory.of(false) } : null
				)
			]
			if (live.level === 'read') extensions.push(EditorState.readOnly.of(true))
		} else {
			extensions = [segmentsExtension(() => live.segments(), live.level === 'read'), segmentCursors(() => live.segments(), () => live.keys(), live.awareness)]
		}
		cm.dispatch({ effects: this.compartment.reconfigure(extensions) })
	}

	private unbind(cm: EditorView): void {
		const binding = this.bound.get(cm)
		if (!binding) return
		this.bound.delete(cm)
		try {
			cm.dispatch({ effects: this.compartment.reconfigure([]) })
		} catch {
			// the editor was already destroyed
		}
		binding.undo?.destroy()
		binding.live.close()
	}

	/** Writes comment edits that stay out of undo, through the note's Y.Text when it is bound in one segment. */
	writeUntracked(cm: EditorView, edits: readonly TextEdit[]): void {
		const binding = this.bound.get(cm)
		const segments = binding?.undo ? binding.live.segments() : []
		writeUntrackedTo(cm, segments.length === 1 ? (segments[0] as Y.Text) : null, edits)
	}

	/** Ends Yjs's current undo step for the note, so the next write is a step of its own (a new comment). */
	startUndoStep(cm: EditorView): void {
		this.bound.get(cm)?.undo?.stopCapturing()
	}

	unbindAll(): void {
		for (const cm of [...this.bound.keys()]) this.unbind(cm)
	}
}
